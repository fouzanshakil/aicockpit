import { promises as fs } from 'fs';
import * as path from 'path';
import { parse as parseYaml } from 'yaml';
import { parse as parseJsonc, ParseError } from 'jsonc-parser';
import { TOOL_DIRS } from './tools';
import type { AgentItem, Kind, ScanContext, Scope, Tool } from './types';

export const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', '.turbo', '.venv', 'venv',
  '__pycache__', 'target', 'Pods', '.pnpm-store', '.cache', 'coverage',
]);

export async function exists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function statSafe(p: string) {
  try { return await fs.stat(p); } catch { return undefined; }
}

export async function readText(p: string): Promise<string | undefined> {
  try { return await fs.readFile(p, 'utf8'); } catch { return undefined; }
}

export async function listDir(p: string) {
  try { return await fs.readdir(p, { withFileTypes: true }); } catch { return []; }
}

/** Recursively list files under dir (follows file symlinks), optionally filtered by extension. */
export async function walkFiles(dir: string, exts: string[], maxDepth = 6, depth = 0): Promise<string[]> {
  if (depth > maxDepth) return [];
  const out: string[] = [];
  for (const e of await listDir(dir)) {
    const full = path.join(dir, e.name);
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      const s = await statSafe(full);
      isDir = !!s?.isDirectory();
      isFile = !!s?.isFile();
    }
    if (isDir) {
      if (IGNORED_DIRS.has(e.name)) continue;
      out.push(...await walkFiles(full, exts, maxDepth, depth + 1));
    } else if (isFile && exts.some((x) => e.name.endsWith(x))) {
      out.push(full);
    }
  }
  return out;
}

export interface Frontmatter { data: Record<string, unknown>; body: string; error?: string }

export function parseFrontmatter(text: string): Frontmatter {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  try {
    const data = parseYaml(m[1]);
    return { data: data && typeof data === 'object' ? (data as Record<string, unknown>) : {}, body: m[2] };
  } catch (err) {
    return { data: {}, body: m[2], error: `Invalid frontmatter: ${(err as Error).message.split('\n')[0]}` };
  }
}

export function parseJsonTolerant(text: string): { value: any; error?: string } {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, { allowTrailingComma: true });
  return errors.length ? { value, error: `JSON syntax error at offset ${errors[0].offset}` } : { value };
}

const SECRET_KEY = /(key|token|secret|password|auth|credential|bearer)/i;
/** Masks values of env/headers maps; keeps keys. */
export function maskRecord(rec: unknown): Record<string, string> | undefined {
  if (!rec || typeof rec !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const k of Object.keys(rec as object)) out[k] = '••••';
  return out;
}
export function looksSecret(k: string) { return SECRET_KEY.test(k); }

export function asStringList(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return undefined;
}

export async function makeFileItem(p: {
  tool: Tool; kind: Kind; scope: Scope; file: string; name: string;
  workspaceRoot?: string; description?: string; alsoReadBy?: Tool[];
  enabled?: AgentItem['enabled']; condition?: AgentItem['condition'];
  meta?: Record<string, unknown>; problems?: string[];
}): Promise<AgentItem> {
  const st = await statSafe(p.file);
  return {
    id: `${p.tool}:${p.kind}:${p.scope}:${p.file}:${p.name}`,
    tool: p.tool, alsoReadBy: p.alsoReadBy ?? [], kind: p.kind, scope: p.scope,
    name: p.name, description: p.description, path: p.file, workspaceRoot: p.workspaceRoot,
    enabled: p.enabled ?? 'on', condition: p.condition, meta: p.meta ?? {},
    sizeBytes: st?.size ?? 0, modified: st?.mtimeMs ?? 0, problems: p.problems ?? [],
  };
}

/** File names that count in any subfolder of a project; ".off" is how AICockpit turns a file off. */
const NESTED_NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md'].flatMap((n) => [n, `${n}.off`]));

async function walkNested(root: string, maxDepth: number): Promise<string[]> {
  const out: string[] = [];
  async function rec(dir: string, depth: number) {
    for (const e of await listDir(dir)) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth && !IGNORED_DIRS.has(e.name) && !TOOL_DIRS.includes(e.name)) await rec(full, depth + 1);
      } else if (NESTED_NAMES.has(e.name)) out.push(full);
    }
  }
  await rec(root, 0);
  return out;
}

/** Instruction files with one of these names in a project, at any level down to the scan depth. Walks the project once per scan. */
export async function findNamed(root: string, names: string[], ctx: Pick<ScanContext, 'maxDepth' | 'walks'>): Promise<string[]> {
  let walk = ctx.walks?.get(root);
  if (!walk) { walk = walkNested(root, ctx.maxDepth); ctx.walks?.set(root, walk); }
  return (await walk).filter((f) => names.includes(path.basename(f)));
}
