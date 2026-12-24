import { promises as fs } from 'fs';
import * as path from 'path';
import { exists, listDir, parseFrontmatter, parseJsonTolerant, readText, walkFiles } from '../core/fsutil';

export type PartKind = 'skill' | 'command' | 'agent' | 'hook' | 'mcp-server' | 'lsp-server' | 'output-style' | 'other';
export const PART_LABEL: Record<PartKind, [one: string, many: string]> = {
  skill: ['skill', 'skills'], command: ['command', 'commands'], agent: ['agent', 'agents'], hook: ['hook', 'hooks'], 'mcp-server': ['MCP server', 'MCP servers'],
  'lsp-server': ['language server', 'language servers'], 'output-style': ['output style', 'output styles'], other: ['other part', 'other parts'],
};

/** One thing that a plugin adds to Claude Code. */
export interface PluginPart {
  kind: PartKind;
  /** Without the plugin's name in front. */
  name: string;
  description?: string;
  /** The file that defines it. */
  path: string;
  bytes: number;
  frontmatter?: Record<string, unknown>;
}

export type Json = Record<string, any>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const PATH_LIST_KEYS = ['skills', 'agents', 'outputStyles'];

export async function readJson(file: string): Promise<any> {
  const text = await readText(file);
  return text === undefined ? undefined : parseJsonTolerant(text).value;
}

/** What a marketplace entry adds to the plugin's own manifest. */
function combine(manifest: Json | undefined, entry: Json | undefined): Json {
  if (!manifest) return entry ?? {};
  if (!entry || entry.strict === false) return manifest;
  const out: Json = { ...manifest };
  for (const k of PATH_LIST_KEYS) if (entry[k] !== undefined) out[k] = [...list(manifest[k]), ...list(entry[k])];
  if (entry.commands !== undefined) out.commands = isObj(entry.commands) && isObj(manifest.commands) ? { ...manifest.commands, ...entry.commands } : [...list(manifest.commands), ...list(entry.commands)];
  for (const k of ['hooks', 'mcpServers', 'lspServers']) if (entry[k] !== undefined) out[k] = [...list(manifest[k]), ...list(entry[k])];
  return out;
}

/** What a plugin contains, following the rules of Claude Code's plugin manifest reference (December 2026). Reads files only. */
export async function pluginParts(root: string, manifest: Json | undefined, entry?: Json): Promise<PluginPart[]> {
  const m = combine(manifest, entry);
  const manifestFile = path.join(root, '.claude-plugin', 'plugin.json');
  const out: PluginPart[] = [];
  const real = await fs.realpath(root).catch(() => root);
  /** Claude Code refuses a path that leads outside the plugin, and so do we. */
  const inside = async (rel: unknown): Promise<string | undefined> => {
    if (typeof rel !== 'string') return undefined;
    const p = await fs.realpath(path.resolve(real, rel)).catch(() => undefined);
    if (!p) return undefined;
    const r = path.relative(real, p);
    return r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r) ? undefined : p;
  };
  const add = async (kind: PartKind, file: string, fallback: string, prefix = '') => {
    const safe = await inside(path.relative(real, file));
    const text = safe && await readText(safe);
    if (text === undefined || safe === undefined) return;
    const fm = parseFrontmatter(text).data;
    const own = kind !== 'command' && typeof fm.name === 'string' && fm.name ? fm.name : fallback;
    out.push({ kind, name: prefix + own, path: safe, bytes: Buffer.byteLength(text), frontmatter: fm, description: fm.description ? String(fm.description) : undefined });
  };
  /** Markdown files of a folder or a single file; subfolders become part of the name. */
  const markdown = async (kind: PartKind, at: string | undefined, nested: boolean) => {
    if (!at) return;
    if (at.endsWith('.md')) { await add(kind, at, path.basename(at, '.md')); return; }
    for (const f of await walkFiles(at, ['.md'])) {
      const dirs = path.relative(at, path.dirname(f)).split(path.sep).filter(Boolean);
      await add(kind, f, path.basename(f, '.md'), nested ? dirs.map((d) => `${d}:`).join('') : '');
    }
  };

  // Skills: the listed folders add to skills/, unless the plugin is the marketplace's own folder and lists them one by one.
  const own = entry?.skills !== undefined && ['.', './'].includes(entry.source) ? [] : ['skills'];
  const hasFolder = await exists(path.join(real, 'skills'));
  if (!hasFolder && m.skills === undefined) await add('skill', path.join(real, 'SKILL.md'), String(m.name ?? path.basename(real)));
  for (const s of [...own, ...list(m.skills)]) {
    const dir = await inside(s);
    if (!dir) continue;
    if (await exists(path.join(dir, 'SKILL.md'))) { await add('skill', path.join(dir, 'SKILL.md'), path.basename(dir)); continue; }
    for (const e of await listDir(dir)) await add('skill', path.join(dir, e.name, 'SKILL.md'), e.name);
  }

  if (isObj(m.commands)) {
    for (const [name, c] of Object.entries(m.commands)) {
      const file = await inside(c?.source);
      if (file) {
        const text = (await readText(file)) ?? '';
        const fm = parseFrontmatter(text).data;
        out.push({ kind: 'command', name, path: file, bytes: Buffer.byteLength(text), frontmatter: fm, description: String(c.description ?? fm.description ?? '') || undefined });
      } else if (typeof c?.content === 'string') out.push({ kind: 'command', name, path: manifestFile, bytes: Buffer.byteLength(c.content), description: c.description });
    }
  } else for (const c of m.commands === undefined ? ['commands'] : list(m.commands)) await markdown('command', await inside(c), true);
  for (const a of m.agents === undefined ? ['agents'] : list(m.agents)) await markdown('agent', await inside(a), m.agents === undefined);
  for (const s of m.outputStyles === undefined ? ['output-styles'] : list(m.outputStyles)) await markdown('output-style', await inside(s), false);

  /** JSON config from a default file and from the manifest, as [file, value] pairs. */
  const configs = async (file: string, extra: unknown): Promise<[string, any][]> => {
    const found: [string, any][] = [];
    for (const c of [file, ...list(extra)]) {
      if (isObj(c)) { found.push([manifestFile, c]); continue; }
      const f = await inside(c);
      if (f?.endsWith('.json')) found.push([f, await readJson(f)]);
      else if (typeof c === 'string' && /\.(mcpb|dxt)$/.test(c)) found.push([f ?? manifestFile, { [path.basename(c).replace(/\.\w+$/, '')]: { command: 'bundle' } }]);
    }
    return found;
  };
  const events = new Map<string, { n: number; file: string }>();
  for (const [file, v] of await configs('hooks/hooks.json', m.hooks)) {
    const map = isObj(v?.hooks) ? v.hooks : file === manifestFile ? v : {};
    for (const [event, groups] of Object.entries<any>(map)) {
      const n = list(groups).reduce<number>((a, g: any) => a + list(g?.hooks).length, 0);
      events.set(event, { n: (events.get(event)?.n ?? 0) + n, file: events.get(event)?.file ?? file });
    }
    if (v?.modules) out.push({ kind: 'hook', name: 'code module', path: file, bytes: 0, description: 'code that runs inside Claude Code' });
  }
  for (const [event, { n, file }] of events) out.push({ kind: 'hook', name: event, path: file, bytes: 0, description: `${n} hook${n === 1 ? '' : 's'}` });

  // Names and kind only: a config can hold keys, so its values are never shown.
  const servers = new Map<string, PluginPart>();
  for (const [file, v] of await configs('.mcp.json', m.mcpServers)) {
    for (const [name, c] of Object.entries<any>(isObj(v?.mcpServers) ? v.mcpServers : v ?? {})) {
      if (isObj(c)) servers.set(name, { kind: 'mcp-server', name, path: file, bytes: 0, description: c.url ? 'remote' : 'runs on this computer' });
    }
  }
  out.push(...servers.values());
  const lsp = new Map<string, PluginPart>();
  for (const [file, v] of await configs('.lsp.json', m.lspServers)) {
    for (const [name, c] of Object.entries<any>(v ?? {})) if (isObj(c)) lsp.set(name, { kind: 'lsp-server', name, path: file, bytes: 0, description: Object.keys(c.extensionToLanguage ?? {}).join(', ') || undefined });
  }
  out.push(...lsp.values());

  for (const [dir, what] of [['workflows', 'workflows'], ['themes', 'color themes'], ['monitors', 'background commands'], ['bin', 'programs Claude can run']]) {
    const files = (await listDir(path.join(real, dir))).filter((e) => e.isFile());
    if (files.length) out.push({ kind: 'other', name: dir, path: path.join(real, dir, files[0].name), bytes: 0, description: `${what}: ${files.map((f) => f.name).join(', ')}` });
  }
  const seen = new Set<string>();
  return out.filter((p) => !seen.has(`${p.kind}:${p.name}:${p.path}`) && seen.add(`${p.kind}:${p.name}:${p.path}`));
}

/** For example "3 skills, 1 hook". */
export function partSummary(parts: PluginPart[]): string {
  return (Object.keys(PART_LABEL) as PartKind[]).flatMap((k) => {
    const n = parts.filter((p) => p.kind === k).length;
    return n ? [`${n} ${PART_LABEL[k][n === 1 ? 0 : 1]}`] : [];
  }).join(', ');
}
