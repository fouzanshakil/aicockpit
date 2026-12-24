import { isDeepStrictEqual } from 'util';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { exists, parseJsonTolerant, readText, statSafe } from '../core/fsutil';
import type { McpFile, McpStyle } from '../core/tools';
import { backupConfig, editJson, writeAtomic } from './io';

/*
 * Every tool writes MCP servers a little differently. This file turns each format into one common form and back:
 *   { command, args, env, cwd }  or  { type: 'http' | 'sse' | 'ws', url, headers }
 * with `${NAME}` for environment variables.
 */
export type McpConfig = Record<string, any>;
/** Variables that Cursor and VS Code fill in themselves. */
export const CURSOR_VARS = new Set(['workspaceFolder', 'workspaceFolderBasename', 'userHome', 'pathSeparator', '/']);

/** Settings about one user's approvals, or about one tool only. They do not travel with a server. */
const LOCAL_KEYS = ['alwaysAllow', 'autoApprove', 'disabledTools', 'enabledTools', 'trust', 'tools', 'gallery', 'sandboxEnabled', 'sandbox', 'source'];

const mapStrings = (v: any, f: (s: string) => string): any => (typeof v === 'string' ? f(v)
  : Array.isArray(v) ? v.map((x) => mapStrings(x, f))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)])) : v);
const isObject = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);

/** One tool's entry in the common form, or undefined when it is not a server this extension understands. */
export function fromStyle(raw: any, style: McpStyle): McpConfig | undefined {
  if (!isObject(raw)) return undefined;
  let c: McpConfig = { ...raw };
  if (style.ref === 'codex') {
    c = {};
    for (const k of ['command', 'args', 'cwd', 'url']) if (raw[k] !== undefined) c[k] = raw[k];
    const env = { ...raw.env };
    for (const v of raw.env_vars ?? []) { const n = typeof v === 'string' ? v : v?.name; if (n) env[n] = '${' + n + '}'; }
    if (Object.keys(env).length) c.env = env;
    const headers: Record<string, string> = { ...raw.http_headers };
    for (const [k, v] of Object.entries(raw.env_http_headers ?? {})) headers[k] = '${' + v + '}';
    if (raw.bearer_token_env_var) headers.Authorization = 'Bearer ${' + raw.bearer_token_env_var + '}';
    if (Object.keys(headers).length) c.headers = headers;
    if (raw.enabled === false) c.disabled = true;
  }
  if (style.ref === 'opencode') {
    if (Array.isArray(c.command)) { c.args = c.command.slice(1); c.command = c.command[0]; }
    if (c.environment) c.env = c.environment;
    delete c.environment;
    if (c.type === 'remote' || c.type === 'local') delete c.type;
    if (c.enabled === false) c.disabled = true;
    delete c.enabled;
    c = mapStrings(c, (s) => s.replace(/\{env:(\w+)\}/g, '${$1}'));
  }
  if (style.ref === 'env') {
    c = mapStrings(c, (s) => s.replace(/\$\{env:(\w+)\}/g, '${$1}')
      .replace(/\$\{input:([\w.-]+)\}/g, (_a, n: string) => '${' + n.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^(\d)/, '_$1') + '}'));
  }
  if (style.urlKey === 'httpUrl' && isObject(c.env)) c.env = mapStrings(c.env, (s) => s.replace(/\$([A-Za-z_]\w*)/g, '${$1}'));

  if (typeof c.httpUrl === 'string') { c.url = c.httpUrl; c.type = 'http'; }
  if (typeof c.serverUrl === 'string' && c.url === undefined) c.url = c.serverUrl;
  delete c.httpUrl; delete c.serverUrl;
  for (const k of LOCAL_KEYS) delete c[k];
  if (typeof c.url === 'string') {
    const t = String(c.type ?? style.untyped ?? 'http');
    c.type = t === 'sse' || t === 'ws' ? t : 'http';
  } else delete c.type;
  return typeof c.command === 'string' || typeof c.url === 'string' ? c : undefined;
}

/** The common form in one tool's format. `unsupported` lists variables the tool has no way to read. */
export function toStyle(cfg: McpConfig, style: McpStyle): { config: McpConfig; unsupported: string[] } {
  const bad = new Set<string>();
  const REF = /\$\{([A-Za-z_]\w*)(:-[^}]*)?\}/g;
  const known = (n: string) => CURSOR_VARS.has(n) || n === 'CLAUDE_PROJECT_DIR';
  let c: McpConfig = JSON.parse(JSON.stringify(cfg));

  if (style.ref === 'codex') {
    const out: McpConfig = {};
    const plain = (v: any) => mapStrings(v, (s) => { for (const m of s.matchAll(REF)) bad.add(m[1]); return s; });
    for (const k of ['command', 'args', 'cwd', 'url']) if (c[k] !== undefined) out[k] = plain(c[k]);
    const env: Record<string, string> = {}, vars: string[] = [];
    for (const [k, v] of Object.entries<any>(c.env ?? {})) if (v === '${' + k + '}') vars.push(k); else env[k] = plain(String(v));
    if (Object.keys(env).length) out.env = env;
    if (vars.length) out.env_vars = vars;
    const headers: Record<string, string> = {}, envHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries<any>(c.headers ?? {})) {
      const whole = /^(Bearer )?\$\{(\w+)\}$/.exec(String(v));
      if (whole?.[1] && k.toLowerCase() === 'authorization') out.bearer_token_env_var = whole[2];
      else if (whole && !whole[1]) envHeaders[k] = whole[2];
      else headers[k] = plain(String(v));
    }
    if (Object.keys(headers).length) out.http_headers = headers;
    if (Object.keys(envHeaders).length) out.env_http_headers = envHeaders;
    return { config: out, unsupported: [...bad] };
  }

  for (const k of Object.keys(c)) {
    const works = style.ref !== 'none' && (!style.refFields || style.refFields.includes(k));
    c[k] = mapStrings(c[k], (s) => s.replace(REF, (all, n, def) => {
      if (known(n)) return all;
      if (!works) { bad.add(n); return all; }
      if (style.ref === 'env') return '${env:' + n + '}';
      if (style.ref === 'opencode') return `{env:${n}}`;
      return def && style.defaults ? all : '${' + n + '}';
    }));
  }
  if (style.ref === 'opencode') {
    const { command, args, env, url, type: _t, ...rest } = c;
    c = url ? { type: 'remote', url, ...rest } : { type: 'local', command: [command, ...(args ?? [])], ...(env && Object.keys(env).length ? { environment: env } : {}), ...rest };
    return { config: c, unsupported: [...bad] };
  }
  if (typeof c.url === 'string') {
    const { type = 'http', url, ...rest } = c;
    if (type === 'http') c = { ...(style.http ? { type: style.http } : {}), [style.urlKey ?? 'url']: url, ...rest };
    else c = { ...(style.urlKey === 'httpUrl' ? {} : { type }), url, ...rest };
  }
  return { config: { ...c, ...style.extra }, unsupported: [...bad] };
}

/** ~/.claude.json can be large and is read once per project, so keep the parsed copy while the file is unchanged. */
const parsed = new Map<string, { stamp: string; value: any }>();
async function parseFile(file: string, toml: boolean): Promise<any> {
  const st = await statSafe(file);
  if (!st?.isFile()) return undefined;
  const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
  const hit = parsed.get(file);
  if (hit?.stamp === stamp) return hit.value;
  const text = (await readText(file)) ?? '';
  let value: any;
  if (toml) { try { value = parseToml(text); } catch { value = undefined; } } else value = parseJsonTolerant(text).value;
  if (st.size > 50_000) parsed.set(file, { stamp, value });
  return value;
}

const dig = (v: any, at: string[]) => at.reduce((o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), v);

/** OpenCode may use opencode.jsonc, and older versions keep servers directly under `mcp`. */
async function locate(f: McpFile): Promise<McpFile> {
  if (f.tool !== 'opencode') return f;
  const file = !(await exists(f.file)) && (await exists(f.file + 'c')) ? f.file + 'c' : f.file;
  const mcp = parseJsonTolerant((await readText(file)) ?? '{}').value?.mcp;
  const old = isObject(mcp) && !isObject(mcp.servers) && Object.values(mcp).some((v: any) => v?.type === 'local' || v?.type === 'remote');
  return { ...f, file, at: old ? ['mcp'] : f.at };
}

/** The servers in one config, in the common form. An unreadable file counts as empty here. */
export async function readServers(f0: McpFile): Promise<Record<string, McpConfig>> {
  const f = await locate(f0);
  const value = await parseFile(f.file, f.style.ref === 'codex');
  const map = dig(value, f.at);
  const out: Record<string, McpConfig> = {};
  if (isObject(map)) for (const [name, raw] of Object.entries(map)) { const c = fromStyle(raw, f.style); if (c) Object.defineProperty(out, name, { value: c, enumerable: true }); }
  return out;
}

/** Sets one server in a config, or removes it when `config` is undefined. The rest of the file keeps its text. */
export async function writeServer(f0: McpFile, name: string, config: McpConfig | undefined, backupDir: string): Promise<void> {
  const f = await locate(f0);
  if (f.style.ref === 'codex') return writeToml(f, name, config, backupDir);
  await editJson(f.file, backupDir, (v) => (config || Object.hasOwn(dig(v, f.at) ?? {}, name) ? [{ path: [...f.at, name], value: config }] : []), f.private ? 0o600 : undefined);
}

/** Uses the tool's own on/off key. Only for tools that document one. */
export async function setServerEnabled(f0: McpFile, name: string, on: boolean, backupDir: string): Promise<void> {
  const f = await locate(f0);
  const raw = dig(await parseFile(f.file, f.style.ref === 'codex'), [...f.at, name]);
  if (!isObject(raw)) throw new Error(`"${name}" is no longer in ${f.file}.`);
  if (f.style.ref === 'codex') {
    const { enabled: _e, ...rest } = raw;
    return writeToml(f, name, on ? rest : { ...rest, enabled: false }, backupDir);
  }
  // Older OpenCode versions use `enabled: false`; everything else uses `disabled: true`.
  const old = f.tool === 'opencode' && f.at.length === 1;
  await editJson(f.file, backupDir, () => [{ path: [...f.at, name, old ? 'enabled' : 'disabled'], value: on ? undefined : !old }]);
}

function tomlHeader(line: string): string[] | undefined {
  const m = /^\s*(\[\[?.+?\]\]?)\s*(#.*)?$/.exec(line);
  if (!m) return undefined;
  try {
    const at: string[] = [];
    let o: any = parseToml(m[1]);
    for (;;) {
      if (Array.isArray(o)) o = o[0];
      const k = Object.keys(o)[0];
      if (k === undefined) return at;
      at.push(k); o = o[k];
    }
  } catch { return undefined; }
}

/** Replaces only the tables of one server, then checks that the result means exactly what was intended. */
async function writeToml(f: McpFile, name: string, config: McpConfig | undefined, backupDir: string): Promise<void> {
  const before = await readText(f.file);
  let value: any;
  try { value = parseToml(before ?? ''); } catch { throw new Error(`${f.file} is not valid TOML, so it was left alone. Fix it and try again.`); }
  const had = Object.hasOwn(dig(value, f.at) ?? {}, name);
  if (!config && !had) return;
  const kept: string[] = [];
  let dropping = false;
  for (const line of (before ?? '').split('\n')) {
    const at = tomlHeader(line);
    if (at) dropping = at[0] === f.at[0] && at[1] === name;
    if (!dropping) kept.push(line);
  }
  let text = kept.join('\n').replace(/\s+$/, '');
  if (config) text += `${text ? '\n\n' : ''}${stringifyToml({ [f.at[0]]: { [name]: config } }).trim()}`;
  if (text) text += '\n';

  const want = JSON.parse(JSON.stringify(value));
  const servers = (want[f.at[0]] ??= {});
  if (config) servers[name] = config; else delete servers[name];
  let got: any;
  try { got = JSON.parse(JSON.stringify(parseToml(text))); } catch { got = undefined; }
  if (got) got[f.at[0]] ??= {};
  if (!isDeepStrictEqual(got, JSON.parse(JSON.stringify(want)))) throw new Error(`${f.file} is laid out in a way that cannot be edited safely, so it was left alone. Change "${name}" there by hand.`);
  await backupConfig(f.file, backupDir);
  await writeAtomic(f.file, text, before === undefined && f.private ? 0o600 : undefined);
}

