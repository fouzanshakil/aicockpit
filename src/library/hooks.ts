import { promises as fs } from 'fs';
import * as path from 'path';
import { exists, parseJsonTolerant, readText } from '../core/fsutil';
import type { Installed, LibraryEnv, Target } from './types';
import { copyItem, editJson, hashText, lexists } from './io';
import { hasSecretText } from './mcp';

/*
 * A library hook is one matcher group of one event: hooks/<name>/hook.json, plus files/ with the
 * scripts it runs from .claude/hooks. Commands are stored in their project form,
 * ${CLAUDE_PROJECT_DIR}/.claude/hooks/..., and rewritten to the Claude folder at the user level.
 */
export interface HookDef { event: string; group: Record<string, any> }

const hooksDir = (t: Target, env: LibraryEnv) => (t.root ? path.join(t.root, '.claude', 'hooks') : path.join(env.claudeDir, 'hooks'));
const mapStrings = (v: any, f: (s: string) => string): any => (typeof v === 'string' ? f(v)
  : Array.isArray(v) ? v.map((x) => mapStrings(x, f))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)])) : v);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toProjectForm(group: any, t: Target, env: LibraryEnv): any {
  const forms = t.root ? [`${esc(t.root)}("?)/\\.claude/hooks/`]
    : [`${esc(env.claudeDir)}("?)/hooks/`, `~()/\\.claude/hooks/`, `\\$\\{?HOME\\}?("?)/\\.claude/hooks/`];
  return mapStrings(group, (s) => {
    let out = s.replace(/\$CLAUDE_PROJECT_DIR\b/g, '${CLAUDE_PROJECT_DIR}');
    for (const f of forms) out = out.replace(new RegExp(f, 'g'), '${CLAUDE_PROJECT_DIR}$1/.claude/hooks/');
    return out;
  });
}
function fromProjectForm(group: any, t: Target, env: LibraryEnv): any {
  if (t.root) return group;
  return mapStrings(group, (s) => s.replace(/\$\{CLAUDE_PROJECT_DIR\}("?)\/\.claude\/hooks\//g, (_a, q) => `${env.claudeDir}${q}/hooks/`));
}

const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
export function hashHook(d: HookDef): string {
  const { matcher, ...rest } = d.group;
  return hashText(JSON.stringify([d.event, matcher && matcher !== '*' ? matcher : '', sorted(rest)]));
}

/** Script paths, relative to the hooks folder, that a group runs. */
function scripts(group: any): string[] {
  const out = new Set<string>();
  mapStrings(group, (s) => {
    for (const m of s.matchAll(/\.claude\/hooks\/([\w./-]+)/g)) if (!m[1].split('/').includes('..')) out.add(m[1]);
    return s;
  });
  return [...out];
}

function hookName(d: HookDef): string {
  const first = d.group.hooks?.[0] ?? {};
  const words = scripts(d.group)[0]?.replace(/\.\w+$/, '') ?? [first.command ?? first.url ?? first.type ?? 'hook'].join(' ');
  const slug = String(words).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-$/, '') || 'hook';
  return `${d.event}-${slug}-${hashHook(d).slice(0, 6)}`;
}

export const hookFiles = (t: Target, env: LibraryEnv) => (t.root
  ? [path.join(t.root, '.claude', 'settings.json'), path.join(t.root, '.claude', 'settings.local.json')]
  : [path.join(env.claudeDir, 'settings.json')]);

async function groupsIn(file: string, t: Target, env: LibraryEnv): Promise<{ def: HookDef; index: number }[]> {
  const hooks = parseJsonTolerant((await readText(file)) ?? '{}').value?.hooks;
  if (!hooks || typeof hooks !== 'object') return [];
  const out: { def: HookDef; index: number }[] = [];
  for (const [event, groups] of Object.entries<any>(hooks)) {
    if (!Array.isArray(groups) || !/^\w+$/.test(event)) continue;
    groups.forEach((g, index) => {
      if (g && typeof g === 'object' && Array.isArray(g.hooks) && g.hooks.length) out.push({ def: { event, group: toProjectForm(g, t, env) }, index });
    });
  }
  return out;
}

export async function scanHooks(t: Target, env: LibraryEnv): Promise<(Installed & { def: HookDef })[]> {
  const out: (Installed & { def: HookDef })[] = [];
  for (const file of hookFiles(t, env)) {
    for (const { def } of await groupsIn(file, t, env)) {
      out.push({
        kind: 'hook', name: hookName(def), path: file, hash: hashHook(def), def,
        skip: hasSecretText(JSON.stringify(def.group)) ? 'its command contains what looks like a key' : undefined,
      });
    }
  }
  return out;
}

export async function readHook(dir: string): Promise<HookDef | undefined> {
  const { value } = parseJsonTolerant((await readText(path.join(dir, 'hook.json'))) ?? 'null');
  return value && typeof value.event === 'string' && /^\w+$/.test(value.event) && Array.isArray(value.group?.hooks) ? value : undefined;
}

/** A script path is used only when it really is inside the hooks folder, so a link cannot pull in private files. */
async function realScript(base: string, rel: string): Promise<string | undefined> {
  try {
    const root = await fs.realpath(base);
    const real = await fs.realpath(path.join(base, rel));
    return real.startsWith(root + path.sep) && (await fs.stat(real)).isFile() ? real : undefined;
  } catch { return undefined; }
}

export async function collectHook(def: HookDef, from: Target, dest: string, env: LibraryEnv): Promise<void> {
  const tmp = `${dest}.aicockpit-tmp`;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.mkdir(tmp, { recursive: true });
  await fs.writeFile(path.join(tmp, 'hook.json'), JSON.stringify(def, null, 2) + '\n');
  for (const s of scripts(def.group)) {
    const src = await realScript(hooksDir(from, env), s);
    if (src) await copyItem(src, path.join(tmp, 'files', s));
  }
  try { await fs.rename(tmp, dest); } catch (e) { await fs.rm(tmp, { recursive: true, force: true }); throw e; }
}

/** Adds the hook to settings.json and its scripts to .claude/hooks. Existing scripts are never overwritten; returns their names if they differ. */
export async function installHook(dir: string, t: Target, env: LibraryEnv): Promise<string[]> {
  const def = await readHook(dir);
  if (!def) throw new Error(`${path.join(dir, 'hook.json')} is not a valid hook.`);
  const kept: string[] = [];
  for (const s of scripts(def.group)) {
    const src = await realScript(path.join(dir, 'files'), s);
    if (!src) continue;
    const dest = path.join(hooksDir(t, env), s);
    if (!(await lexists(dest))) await copyItem(src, dest);
    else if ((await readText(dest)) !== (await readText(src))) kept.push(s);
  }
  await editJson(hookFiles(t, env)[0], env.backupDir, (v) => {
    const cur = v.hooks?.[def.event];
    const group = fromProjectForm(def.group, t, env);
    return [{ path: ['hooks', def.event], value: Array.isArray(cur) ? [...cur, group] : [group] }];
  });
  return kept;
}

/** Takes the hook out of the settings files. Its scripts stay, because other hooks may use them. */
export async function removeHook(hash: string, t: Target, env: LibraryEnv): Promise<void> {
  for (const file of hookFiles(t, env)) {
    if (!(await exists(file))) continue;
    const hits = (await groupsIn(file, t, env)).filter((g) => hashHook(g.def) === hash);
    if (!hits.length) continue;
    await editJson(file, env.backupDir, (v) => [...new Set(hits.map((h) => h.def.event))].map((event) => {
      const drop = new Set(hits.filter((h) => h.def.event === event).map((h) => h.index));
      const left = v.hooks[event].filter((_: unknown, i: number) => !drop.has(i));
      return { path: ['hooks', event], value: left.length ? left : undefined };
    }));
  }
}
