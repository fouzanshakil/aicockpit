import { looksSecret } from '../core/fsutil';
import { mcpFiles, type McpFile, type McpStyle } from '../core/tools';
import type { Installed, LibraryEnv, Target } from './types';
import { hashText } from './io';
import { CURSOR_VARS, readServers, toStyle, writeServer, type McpConfig } from './mcp-format';

export { readServers, type McpConfig };

/*
 * MCP configs often hold keys. The library stores each server with every value that could be a key
 * replaced by a `${NAME}` reference; the real values go to the caller, which keeps them in the
 * editor's secret storage. mcp-format.ts turns that form into what each tool expects.
 */

export type Secrets = Record<string, string>;

const REF = /\$\{[^}]*\}/g;
const TOKEN = /(sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|xapp-|AKIA|ASIA|AIza|ya29\.|eyJ|npm_|hf_|lin_api_|ntn_|secret_|sbp_|dop_v1_|SG\.)[\w.\-]{8,}/;
const SECRET_NAME = /(key|token|secret|passw|pwd|auth|credential|bearer|cookie|session|private|signature|dsn)/i;

/** Short words that only count on their own, so that PATH, "pattern" and "compass" do not match. */
const SECRET_WORD = /(^|[^a-z])(pass|pat|pw|pin|otp|creds?)([^a-z]|$)|pass(phrase|code)|(pg|my|db|sql|user|smtp|redis)pass$|conn(ection)?[_-]?str/i;
const isSecretName = (n: string) => looksSecret(n) || SECRET_NAME.test(n) || SECRET_WORD.test(n);

/** True for text that carries a recognisable key, or a user:password pair in a URL. */
export function hasSecretText(s: string): boolean {
  const t = s.replace(REF, '');
  return TOKEN.test(t) || /:\/\/[^/\s:@]*:[^/\s@]+@/.test(t)
    || /\b(authorization|x-api-key)\s*:\s*(bearer |basic )?[\w.\-+/=]{8,}/i.test(t)
    || /\b[\w-]*(api[_-]?key|token|secret|password)["']?\s*[=:]\s*["']?[\w.\-+/]{8,}/i.test(t)
    || /\bbearer\s+[\w.\-+/=]{8,}/i.test(t)
    // Database settings such as "Server=db;Uid=me;Pwd=...". A shell variable is not a key.
    || /(^|[;&\s"'])(pwd|pass|passwd|password|passphrase|pgpass(word)?)\s*=\s*["']?[^\s;&"'$]{3,}/i.test(t);
}
/** Long random-looking argument, such as a bare key. */
const looksRandom = (s: string) => /^[A-Za-z0-9_\-+=.]{24,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);

/** Env and header values are treated as secret unless they are plainly harmless. */
function harmless(name: string, value: string): boolean {
  const rest = value.replace(REF, '').replace(/^(Bearer|Basic|Token)\s*$/i, '').trim();
  if (!rest) return true;
  if (isSecretName(name) || hasSecretText(value)) return false;
  return /^(true|false|\d{1,5}|[a-z]{1,12}|[a-z]+\/[a-z*.+-]{1,20})$/i.test(rest)
    || /^https?:\/\/[^\s?#@]+$/.test(rest) && !rest.split('/').some(looksRandom)
    || /^(~|\/|[A-Z]:\\|\.\.?\/)[^\s=?]*$/.test(rest) && !rest.split(/[\\/]/).some(looksRandom);
}

const varName = (...parts: string[]) => parts.join('_').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1');

/** Splits a server config into a shareable config and the secret values taken out of it. */
export function sanitizeMcp(server: string, raw: McpConfig): { config: McpConfig; secrets: Secrets } {
  const cfg: McpConfig = JSON.parse(JSON.stringify(raw ?? {}).replace(/\$\{env:(\w+)\}/g, '${$1}'));
  const secrets: Secrets = {};
  const take = (name: string, value: string) => {
    let n = name;
    for (let i = 2; secrets[n] !== undefined && secrets[n] !== value; i++) n = `${name}_${i}`;
    secrets[n] = value;
    return '${' + n + '}';
  };

  for (const [k, v] of Object.entries(cfg.env ?? {})) {
    const s = String(v);
    cfg.env[k] = harmless(k, s) ? s : take(/^\w+$/.test(k) ? k : varName(server, k), s);
  }
  for (const [k, v] of Object.entries(cfg.headers ?? {})) {
    const s = String(v);
    if (harmless(k, s)) { cfg.headers[k] = s; continue; }
    const m = /^(Bearer|Basic|Token)\s+(.+)$/i.exec(s);
    cfg.headers[k] = m ? `${m[1]} ${take(varName(server, k), m[2])}` : take(varName(server, k), s);
  }

  const url = (s: string): string => s
    .replace(/(:\/\/)([^/\s@]+)@/, (all, p, cred) => (cred.replace(REF, '').replace(':', '') ? `${p}${take(varName(server, 'URL_LOGIN'), cred)}@` : all))
    .replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (all, sep, k, v) => (!v.replace(REF, '') || !(isSecretName(k) || TOKEN.test(v) || looksRandom(v)) ? all : `${sep}${k}=${take(varName(server, k), v)}`))
    .replace(/(\/)([^/?#\s$]{24,})(?=[/?#]|$)/g, (all, p, seg) => (looksRandom(seg) || TOKEN.test(seg) ? `${p}${take(varName(server, 'URL_KEY'), seg)}` : all));
  for (const k of ['url', 'serverUrl']) if (typeof cfg[k] === 'string') cfg[k] = url(cfg[k]);

  if (Array.isArray(cfg.args)) {
    let flag = '';
    cfg.args = cfg.args.map((a: unknown) => {
      const s = String(a);
      const prev = flag;
      flag = '';
      // Docker's way to set a variable: judged as strictly as `env`, because the value goes to the same place.
      const set = /^((?:-e|--env)=?)?(\w+)=(.*)$/s.exec(s);
      if (set && (set[1] || /^(-e|--env)$/.test(prev))) return harmless(set[2], set[3]) ? s : `${set[1] ?? ''}${set[2]}=${take(varName(server, set[2]), set[3])}`;
      const login = /^([^\s:/]+):(.+)$/.exec(s);
      if (login && /^(-u|--user)$/.test(prev) && !/^\d+:\d+$/.test(s) && login[2].replace(REF, '')) return `${login[1]}:${take(varName(server, 'LOGIN'), login[2])}`;
      const eq = /^(--?[\w-]+|\w+)=(.*)$/s.exec(s);
      if (eq) return harmless(eq[1], eq[2]) || (!isSecretName(eq[1]) && !hasSecretText(eq[2]) && !looksRandom(eq[2])) ? s : `${eq[1]}=${take(varName(server, eq[1]), eq[2])}`;
      if (/^--?[\w-]+$/.test(s) && !TOKEN.test(s)) { flag = s; return s; }
      if (!s.replace(REF, '')) return s;
      if (prev && isSecretName(prev)) return take(varName(server, prev), s);
      if (/:\/\//.test(s) && !/\s/.test(s)) return url(s);
      const h = /^([\w-]+)\s*:\s*(Bearer |Basic |Token )?(.+)$/i.exec(s);
      if (h && !harmless(h[1], h[3]) && (isSecretName(h[1]) || hasSecretText(s))) return `${h[1]}: ${h[2] ?? ''}${take(varName(server, h[1]), h[3])}`;
      return hasSecretText(s) || looksRandom(s) ? take(varName(server, 'ARG'), s) : s;
    });
  }
  // `command`, and any field this version does not know (oauth and the like): a key-like string is taken whole.
  const other = (v: any, name: string): any => {
    if (typeof v === 'string') return v.replace(REF, '') && (isSecretName(name) && !/^(https?:\/\/\S+|[a-z]{1,12})$/i.test(v) || hasSecretText(v)) ? take(varName(server, name), v) : v;
    if (Array.isArray(v)) return v.map((x) => other(x, name));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, other(x, k)]));
    return v;
  };
  for (const k of Object.keys(cfg)) if (!['env', 'headers', 'url', 'serverUrl', 'args', 'type'].includes(k)) cfg[k] = other(cfg[k], k);
  return { config: cfg, secrets };
}

/** Names of the `${NAME}` references in a config that have no default. */
export function references(cfg: McpConfig): string[] {
  const out = new Set<string>();
  for (const m of JSON.stringify(cfg).matchAll(/\$\{([A-Za-z_]\w*)\}/g)) if (!CURSOR_VARS.has(m[1]) && m[1] !== 'CLAUDE_PROJECT_DIR') out.add(m[1]);
  return [...out];
}

/** The config to write for one tool. Known `values` replace their references; the rest stay references. */
export function renderMcp(cfg: McpConfig, style: McpStyle, values: Secrets = {}): { config: McpConfig; unsupported: string[] } {
  const walk = (v: any): any => {
    if (typeof v === 'string') return v.replace(/\$\{([A-Za-z_]\w*)(:-[^}]*)?\}/g, (all, n) => (Object.hasOwn(values, n) ? values[n] : all));
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return toStyle(walk(cfg), style);
}

/** Same hash for the same server, whichever tool's file it is in and whether keys are inline or references. */
export function hashMcp(server: string, raw: McpConfig): string {
  const { config } = sanitizeMcp(server, raw);
  const { disabled: _d, type, ...rest } = config;
  if (typeof rest.url === 'string') rest.type = type ?? 'http';
  const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
      : typeof v === 'string' ? v.replace(REF, '${}') : v);
  for (const k of ['env', 'headers', 'args']) if (rest[k] && !Object.keys(rest[k]).length) delete rest[k];
  return hashText(JSON.stringify(sorted(rest)));
}

export const mcpSpots = (t: Target, env: LibraryEnv): McpFile[] => mcpFiles(t.root, env);

export async function scanMcp(t: Target, env: LibraryEnv): Promise<Installed[]> {
  const out: Installed[] = [];
  for (const s of mcpSpots(t, env)) {
    for (const [name, cfg] of Object.entries(await readServers(s))) {
      out.push({ kind: 'mcp-server', name, path: s.file, place: s.id, where: s.label, hash: hashMcp(name, cfg) });
    }
  }
  return out;
}

/**
 * Writes a server to one place. Real key values go only into files that only this user reads (such as
 * ~/.claude.json); project files always get references, because they are usually committed.
 */
export async function installMcp(name: string, cfg: McpConfig, t: Target, place: string, env: LibraryEnv, values: Secrets): Promise<void> {
  const spot = mcpSpots(t, env).find((s) => s.id === place);
  if (!spot) throw new Error('That place is not available here.');
  if (spot.style.httpOnly && typeof cfg.url === 'string' && cfg.type && cfg.type !== 'http') throw new Error(`${spot.label} only takes remote servers that use streamable HTTP, and this one uses ${cfg.type}.`);
  const clean = sanitizeMcp(name, cfg);
  const { config, unsupported } = renderMcp(clean.config, spot.style, spot.private ? { ...values, ...clean.secrets } : {});
  if (unsupported.length) {
    throw new Error(spot.private ? `${spot.label} needs the value of ${unsupported.join(', ')}, because it cannot read it from the environment.`
      : `${spot.label} cannot read ${unsupported.join(', ')} from the environment, and a key should not be written to a project file. Add this server under "All projects" instead.`);
  }
  await writeServer(spot, name, config, env.backupDir);
}

export async function removeMcp(name: string, t: Target, places: string[], env: LibraryEnv): Promise<void> {
  for (const s of mcpSpots(t, env)) if (places.includes(s.id)) await writeServer(s, name, undefined, env.backupDir);
}

/** Key values written out in any of a target's configs for one server. */
export async function secretsIn(name: string, t: Target, env: LibraryEnv): Promise<Secrets> {
  const out: Secrets = {};
  for (const s of mcpSpots(t, env)) {
    const servers = await readServers(s);
    if (Object.hasOwn(servers, name)) Object.assign(out, sanitizeMcp(name, servers[name]).secrets);
  }
  return out;
}
