import { promises as fs } from 'fs';
import * as path from 'path';
import { exists, listDir, parseFrontmatter, parseJsonTolerant, readText, statSafe, walkFiles } from '../core/fsutil';
import { backupItem, copyItem, hashPath, lexists, MAX_ITEM_BYTES, removeItem, writeAtomic } from './io';
import { collectHook, hashHook, installHook, readHook, removeHook, scanHooks } from './hooks';
import { INSTRUCTION_FILES, skillFoldersFor, SKILL_FOLDERS, TOOL_FOLDERS, type FolderSpec, type InstructionFile } from '../core/tools';
import { hashMcp, installMcp, mcpSpots, readServers, references, removeMcp, sanitizeMcp, scanMcp, type McpConfig, type Secrets } from './mcp';
import { keyOf, type FileKind, type Installed, type LibraryEntry, type LibraryEnv, type LibraryKind, type State, type Target } from './types';

/** End of a file name that turns the file off; services/switches.ts explains it. */
const OFF = '.off';

/** Marks a folder as a library, and remembers items the user deleted so they are not collected again. */
export const MARKER = '.aicockpit-library.json';

interface FileSpec {
  dir: string; // folder in the library
  ext?: string; // undefined: the item is a folder with a SKILL.md
  /** Where copies are looked for; new ones go into the first. */
  project: string[];
  user: (e: LibraryEnv) => string[];
  /** Subfolders that hold something else. */
  skip?: string[];
}
const toolFolder = ([kind, f]: [string, FolderSpec]): [string, FileSpec] => [kind, { dir: `${kind}s`, ext: f.ext, project: f.project, user: (e) => f.user.map((u) => u(e)), skip: f.skip }];
export const FILE_SPECS: Record<FileKind, FileSpec> = {
  skill: {
    dir: 'skills', project: SKILL_FOLDERS.flatMap((f) => f.project ?? []),
    user: (e) => SKILL_FOLDERS.flatMap((f) => f.user?.(e) ?? []),
  },
  agent: { dir: 'agents', ext: '.md', project: ['.claude/agents'], user: (e) => [path.join(e.claudeDir, 'agents')] },
  command: { dir: 'commands', ext: '.md', project: ['.claude/commands'], user: (e) => [path.join(e.claudeDir, 'commands')] },
  rule: { dir: 'rules', ext: '.md', project: ['.claude/rules'], user: (e) => [path.join(e.claudeDir, 'rules')] },
  'output-style': { dir: 'output-styles', ext: '.md', project: ['.claude/output-styles'], user: (e) => [path.join(e.claudeDir, 'output-styles')] },
  // Cursor keeps user rules in its own settings, not in files, so these are for projects only.
  'cursor-rule': { dir: 'cursor-rules', ext: '.mdc', project: ['.cursor/rules'], user: () => [] },
  ...(Object.fromEntries(Object.entries(TOOL_FOLDERS).map(toolFolder)) as Record<keyof typeof TOOL_FOLDERS, FileSpec>),
};
const FILE_KINDS = Object.keys(FILE_SPECS) as FileKind[];
const isFileKind = (k: LibraryKind): k is FileKind => k in FILE_SPECS;

const dirsFor = (k: FileKind, t: Target, env: LibraryEnv) => (t.root ? FILE_SPECS[k].project.map((d) => path.join(t.root!, d)) : FILE_SPECS[k].user(env));
/** Some tools keep user-level rules in their own settings instead of files, so those rules are for projects only. */
export const supports = (k: LibraryKind, t: Target) => !!t.root || !isFileKind(k) || k === 'skill' || FILE_SPECS[k].user({ home: '/', claudeDir: '/', backupDir: '/', tools: [] }).length > 0;

async function itemsIn(k: FileKind, dir: string, off = false): Promise<{ name: string; path: string; off?: boolean }[]> {
  const { ext: plain, skip } = FILE_SPECS[k];
  const ext = plain && off ? plain + OFF : plain;
  const mark = off ? { off } : {};
  if (ext) {
    return (await walkFiles(dir, [ext])).filter((f) => !path.basename(f).startsWith('.'))
      .filter((f) => { const parts = path.relative(dir, f).split(path.sep); return parts.length === 1 || !skip?.includes(parts[0]); })
      .map((f) => ({ name: path.relative(dir, f).slice(0, -ext.length).split(path.sep).join('/'), path: f, ...mark }));
  }
  const out: { name: string; path: string; off?: boolean }[] = [];
  for (const e of await listDir(dir)) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    const on = await exists(path.join(p, 'SKILL.md'));
    if (off ? !on && (await exists(path.join(p, 'SKILL.md' + OFF))) : on) out.push({ name: e.name, path: p, ...mark });
  }
  return out;
}

/** Everything in a project (or at the user level) that the library can hold. */
export async function scanTarget(t: Target, env: LibraryEnv): Promise<Installed[]> {
  const out: Installed[] = [];
  for (const kind of FILE_KINDS) {
    for (const dir of dirsFor(kind, t, env)) {
      for (const i of [...await itemsIn(kind, dir), ...await itemsIn(kind, dir, true)]) {
        try {
          const hash = await hashPath(i.path);
          out.push({ kind, ...i, hash, skip: hash.startsWith('too-big') ? `it is larger than ${MAX_ITEM_BYTES / 1e6} MB` : undefined });
        } catch { /* vanished or unreadable: leave it out */ }
      }
    }
  }
  const all = [...out, ...await scanInstructions(t, env), ...await scanMcp(t, env), ...await scanHooks(t, env)];
  await skipOutside(all, t);
  return all;
}

/**
 * A repo can contain a link to any file on the computer, such as a private key. Such an item is shown, but never copied
 * into the library. Links at the user level are the user's own, so they are fine.
 */
async function skipOutside(items: Installed[], t: Target): Promise<void> {
  if (!t.root) return;
  const root = await fs.realpath(t.root).catch(() => t.root!);
  const seen = new Map<string, Promise<boolean>>();
  const outside = async (p: string) => { const real = await fs.realpath(p).catch(() => undefined); return !real || (real !== root && !real.startsWith(root + path.sep)); };
  for (const i of items) {
    if (i.place === 'claude-private') continue; // ~/.claude.json, which is outside by design
    let o = seen.get(i.path);
    if (!o) seen.set(i.path, o = outside(i.path));
    if (await o) i.skip ??= 'it is a link to a place outside its project';
  }
}

const instructionPath = (f: InstructionFile, t: Target, env: LibraryEnv) => (t.root ? f.project && path.join(t.root, f.project) : f.user?.(env));
/** The instruction files a target can have, such as CLAUDE.md and AGENTS.md. */
export function instructionSpots(t: Target, env: LibraryEnv): { spec: InstructionFile; path: string; label: string }[] {
  return INSTRUCTION_FILES.flatMap((spec) => {
    const p = instructionPath(spec, t, env);
    return p ? [{ spec, path: p, label: t.root ? spec.project! : p.startsWith(env.home + path.sep) ? `~/${path.relative(env.home, p).split(path.sep).join('/')}` : p }] : [];
  });
}

/** An instruction file is named after its project, because every project has its own CLAUDE.md. */
async function scanInstructions(t: Target, env: LibraryEnv): Promise<Installed[]> {
  const who = (t.label ?? (t.root ? path.basename(t.root) : 'user')).replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '') || 'project';
  const out: Installed[] = [];
  for (const s of instructionSpots(t, env)) {
    const off = !(await exists(s.path)) && (await exists(s.path + OFF));
    const file = off ? s.path + OFF : s.path;
    const st = await statSafe(file);
    if (!st?.isFile() || !st.size) continue;
    try { out.push({ kind: 'instructions', name: `${who}.${s.spec.tag}`, path: file, ...(off ? { off } : {}), hash: await hashPath(file), where: s.label, tag: s.spec.tag }); } catch { /* unreadable */ }
  }
  return out;
}

const mcpFile = (lib: string, name: string) => path.join(lib, 'mcp', `${encodeURIComponent(name)}.json`);

export async function readMcpEntry(e: LibraryEntry): Promise<McpConfig> {
  const { value, error } = parseJsonTolerant((await readText(e.path)) ?? '');
  if (error || !value || typeof value !== 'object') throw new Error(`${e.path} is not valid JSON.`);
  return value;
}

export async function listLibrary(lib: string): Promise<LibraryEntry[]> {
  const out: LibraryEntry[] = [];
  for (const kind of FILE_KINDS) {
    for (const i of await itemsIn(kind, path.join(lib, FILE_SPECS[kind].dir))) {
      const file = kind === 'skill' ? path.join(i.path, 'SKILL.md') : i.path;
      const fm = parseFrontmatter((await readText(file)) ?? '');
      try {
        out.push({ kind, ...i, file, hash: await hashPath(i.path), description: fm.data.description ? String(fm.data.description) : undefined, problems: fm.error ? [fm.error] : [] });
      } catch { /* vanished */ }
    }
  }
  for (const e of await listDir(path.join(lib, 'instructions'))) {
    if (!e.name.endsWith('.md') || e.name.startsWith('.')) continue;
    const p = path.join(lib, 'instructions', e.name);
    try {
      const first = ((await readText(p)) ?? '').split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').slice(0, 120);
      out.push({ kind: 'instructions', name: e.name.slice(0, -3), path: p, file: p, hash: await hashPath(p), description: first, problems: [] });
    } catch { /* vanished */ }
  }
  for (const e of await listDir(path.join(lib, 'mcp'))) {
    if (!e.name.endsWith('.json') || e.name.startsWith('.')) continue;
    const p = path.join(lib, 'mcp', e.name);
    let name = e.name.slice(0, -5);
    try { name = decodeURIComponent(name); } catch { /* keep the raw name */ }
    const { value, error } = parseJsonTolerant((await readText(p)) ?? '');
    const ok = !error && value && typeof value === 'object';
    const clean = ok ? sanitizeMcp(name, value) : undefined;
    const problems = ok ? [] : ['Not valid JSON'];
    if (clean && Object.keys(clean.secrets).length) problems.push('Contains what looks like a key. Replace it with a ${NAME} reference.');
    const c = clean?.config;
    out.push({
      kind: 'mcp-server', name, path: p, file: p, hash: ok ? hashMcp(name, value) : '', problems,
      description: c ? (c.url ? `remote: ${c.url}` : [c.command, ...(c.args ?? [])].join(' ')) : undefined,
    });
  }
  for (const e of await listDir(path.join(lib, 'hooks'))) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name.endsWith('.aicockpit-tmp')) continue;
    const p = path.join(lib, 'hooks', e.name);
    const def = await readHook(p);
    out.push({
      kind: 'hook', name: e.name, path: p, file: path.join(p, 'hook.json'), hash: def ? hashHook(def) : '', problems: def ? [] : ['hook.json is missing or not valid'],
      description: def ? `${def.event}${def.group.matcher ? ` (${def.group.matcher})` : ''}: ${def.group.hooks.map((h: any) => h?.command ?? h?.url ?? h?.type).join('; ')}` : undefined,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Copies of a library item in one target. Hooks have no name of their own in settings, so they match by content.
 * Instruction files match by content too, and by name in the project they came from, where an edit shows as "differs".
 */
export function copiesOf(e: LibraryEntry, installed: Installed[]): Installed[] {
  return installed.filter((i) => i.kind === e.kind && (e.kind === 'hook' ? i.hash === e.hash : i.name === e.name || (e.kind === 'instructions' && i.hash === e.hash)));
}
export function stateOf(e: LibraryEntry, installed: Installed[]): State {
  const c = copiesOf(e, installed);
  return !c.length ? 'absent' : c.every((i) => i.hash === e.hash) ? 'same' : 'differs';
}

async function readIgnored(lib: string): Promise<Set<string>> {
  const v = parseJsonTolerant((await readText(path.join(lib, MARKER))) ?? '{}').value;
  return new Set(Array.isArray(v?.ignored) ? v.ignored.map(String) : []);
}
async function writeIgnored(lib: string, s: Set<string>) {
  await writeAtomic(path.join(lib, MARKER), JSON.stringify({ version: 1, ignored: [...s].sort() }, null, 2) + '\n');
}

export async function initLibrary(lib: string): Promise<void> {
  await fs.mkdir(lib, { recursive: true });
  if (!(await lexists(path.join(lib, MARKER)))) await writeIgnored(lib, new Set());
}
export const isLibrary = (dir: string) => lexists(path.join(dir, MARKER));

export type KeepSecrets = (server: string, secrets: Secrets, root: string | undefined) => Promise<void>;

async function addToLibrary(i: Installed, t: Target, lib: string, env: LibraryEnv, keep: KeepSecrets): Promise<void> {
  if (isFileKind(i.kind)) {
    const { dir, ext } = FILE_SPECS[i.kind];
    const dest = path.join(lib, dir, ...i.name.split('/')) + (ext ?? '');
    await copyItem(i.path, dest);
    if (i.off && !ext) await fs.rename(path.join(dest, 'SKILL.md' + OFF), path.join(dest, 'SKILL.md'));
  } else if (i.kind === 'mcp-server') {
    const spot = mcpSpots(t, env).find((s) => s.id === i.place)!;
    const raw = (await readServers(spot))[i.name];
    if (!raw) throw new Error('it is no longer there');
    const { config, secrets } = sanitizeMcp(i.name, raw);
    delete config.disabled;
    await writeAtomic(mcpFile(lib, i.name), JSON.stringify(config, null, 2) + '\n');
    if (Object.keys(secrets).length) await keep(i.name, secrets, t.root);
  } else if (i.kind === 'instructions') {
    await copyItem(i.path, path.join(lib, 'instructions', `${i.name}.md`));
  } else {
    const def = (i as Installed & { def?: any }).def;
    const dest = path.join(lib, 'hooks', i.name);
    if (!(await lexists(dest))) await collectHook(def, t, dest, env);
  }
}

export interface CollectResult { added: Installed[]; skipped: { item: Installed; reason: string }[] }

/**
 * Copies everything the library does not have yet into it. Never changes a project and never replaces a
 * library item: a copy with the same name but other content shows up as "differs" for the user to settle.
 */
export async function collect(scans: { target: Target; installed: Installed[] }[], lib: string, env: LibraryEnv, keep: KeepSecrets): Promise<CollectResult> {
  await initLibrary(lib);
  const have = await listLibrary(lib);
  const names = new Set(have.map(keyOf));
  // The same hook or instruction text in several projects is one library item.
  const byContent = (k: LibraryKind) => k === 'hook' || k === 'instructions';
  const contents = new Set(have.filter((e) => byContent(e.kind)).map((e) => e.kind + e.hash));
  const ignored = await readIgnored(lib);
  const res: CollectResult = { added: [], skipped: [] };
  for (const { target, installed } of scans) {
    for (const i of installed) {
      const key = keyOf(i);
      if (names.has(key) || ignored.has(key) || (byContent(i.kind) && contents.has(i.kind + i.hash))) continue;
      if (i.skip) { res.skipped.push({ item: i, reason: i.skip }); continue; }
      try {
        await addToLibrary(i, target, lib, env, keep);
        names.add(key);
        if (byContent(i.kind)) contents.add(i.kind + i.hash);
        res.added.push(i);
      } catch (e: any) { res.skipped.push({ item: i, reason: e.message }); }
    }
  }
  return res;
}

/** A project's folder may be a link to a shared place. Changing it there would change other projects too, so refuse. */
async function assertOwn(p: string, t: Target): Promise<void> {
  if (!t.root) return;
  const root = await fs.realpath(t.root);
  let dir = path.dirname(p);
  while (!(await lexists(dir))) dir = path.dirname(dir);
  const real = await fs.realpath(dir);
  if (real !== root && !real.startsWith(root + path.sep)) {
    throw new Error(`${path.dirname(p)} is a link to ${real}, outside this project, so it was left alone.`);
  }
}

export interface InstallOptions {
  /** MCP servers: ids of the configs to write. Instructions: tags of the files to write. */
  places?: string[];
  values?: Secrets;
}
export interface InstallResult { /** Environment variables the user still has to set. */ needs: string[]; /** Hook scripts that already existed with other content and were kept. */ kept: string[] }

/** Copies `src` over `dest`, after backing up what was there. */
async function replaceItem(src: string, dest: string, t: Target, env: LibraryEnv): Promise<void> {
  await assertOwn(dest, t);
  // A skill that was turned off stays off; for single files the ".off" name does that by itself.
  const off = !(await exists(path.join(dest, 'SKILL.md'))) && (await exists(path.join(dest, 'SKILL.md' + OFF)));
  if (await lexists(dest)) {
    if ((await fs.lstat(dest)).isSymbolicLink()) throw new Error(`${dest} is a link to another place, so it was left alone. Edit the original instead.`);
    await removeItem(dest, env.backupDir);
  }
  await copyItem(src, dest);
  if (off) await fs.rename(path.join(dest, 'SKILL.md'), path.join(dest, 'SKILL.md' + OFF));
}

/** Folders for a new copy: for skills, enough folders to reach every tool in use; otherwise the one the project already uses. */
async function newDirs(k: FileKind, t: Target, env: LibraryEnv): Promise<string[]> {
  if (k === 'skill') return skillFoldersFor(env.tools, !t.root).map((f) => (t.root ? path.join(t.root, f.project!) : f.user!(env)));
  const dirs = dirsFor(k, t, env);
  if (!t.root) return dirs.slice(0, 1);
  const tops = await Promise.all(FILE_SPECS[k].project.map((d) => statSafe(path.join(t.root!, d.split('/')[0]))));
  // A plain file such as an old .clinerules blocks the folder of the same name.
  const pick = dirs.find((_d, i) => tops[i]?.isDirectory()) ?? dirs.find((_d, i) => !tops[i]) ?? dirs[0];
  return [pick];
}

/** Puts a library item into a target, replacing the target's copy if there is one (after a backup). */
export async function install(e: LibraryEntry, t: Target, env: LibraryEnv, opts: InstallOptions = {}): Promise<InstallResult> {
  if (!supports(e.kind, t)) throw new Error('These rules can only be added to projects.');
  if (e.kind === 'instructions') {
    const spots = instructionSpots(t, env);
    const own = copiesOf(e, await scanTarget(t, env)).map((c) => c.path);
    const wanted = opts.places ? spots.filter((s) => opts.places!.includes(s.spec.tag)).map((s) => s.path) : own.length ? own : spots.filter((s) => s.spec.tag === 'CLAUDE').map((s) => s.path);
    for (const p of wanted) await replaceItem(e.path, p, t, env);
    return { needs: [], kept: [] };
  }
  if (isFileKind(e.kind)) {
    const copies = copiesOf(e, await scanTarget(t, env));
    const { ext } = FILE_SPECS[e.kind];
    const dests = copies.length ? copies.map((c) => c.path) : (await newDirs(e.kind, t, env)).map((d) => path.join(d, ...e.name.split('/')) + (ext ?? ''));
    for (const dest of dests) {
      if (!copies.length && (await lexists(dest))) throw new Error(`${dest} already exists and is not a ${e.kind}.`);
      await replaceItem(e.path, dest, t, env);
    }
    return { needs: [], kept: [] };
  }
  if (e.kind === 'hook') return { needs: [], kept: await installHook(e.path, t, env) };

  const cfg = await readMcpEntry(e);
  const places = opts.places ?? [t.root ? 'claude-shared' : 'claude-private'];
  const needs = new Set<string>();
  for (const p of places) {
    await installMcp(e.name, cfg, t, p, env, opts.values ?? {});
    const isPrivate = mcpSpots(t, env).find((s) => s.id === p)?.private;
    const { config, secrets } = sanitizeMcp(e.name, cfg);
    for (const r of references(config)) if (!isPrivate || (opts.values?.[r] === undefined && secrets[r] === undefined)) needs.add(r);
  }
  return { needs: [...needs], kept: [] };
}

/** Takes every copy of an item out of a target. The library copy stays. */
export async function uninstall(e: LibraryEntry, t: Target, env: LibraryEnv): Promise<void> {
  const copies = copiesOf(e, await scanTarget(t, env));
  if (e.kind === 'mcp-server') await removeMcp(e.name, t, copies.map((c) => c.place!), env);
  else if (e.kind === 'hook') await removeHook(e.hash, t, env);
  else {
    for (const c of copies) await assertOwn(c.path, t);
    for (const c of copies) await removeItem(c.path, env.backupDir);
  }
}

/** Replaces the library item with a target's version of it. */
export async function promote(e: LibraryEntry, i: Installed, t: Target, lib: string, env: LibraryEnv, keep: KeepSecrets): Promise<void> {
  if (i.skip) throw new Error(`"${i.name}" was not saved: ${i.skip}.`);
  await backupItem(e.path, env.backupDir);
  // Move the old one aside first, so a failed copy can be undone.
  const aside = path.join(path.dirname(e.path), `.aicockpit-old-${path.basename(e.path)}`);
  await fs.rm(aside, { recursive: true, force: true });
  await fs.rename(e.path, aside);
  try { await addToLibrary(i, t, lib, env, keep); } catch (err) { await fs.rename(aside, e.path); throw err; }
  await fs.rm(aside, { recursive: true, force: true });
}

/** Deletes an item from the library only. Projects keep their copies, and it is not collected again. */
export async function deleteFromLibrary(e: LibraryEntry, lib: string, env: LibraryEnv): Promise<void> {
  await removeItem(e.path, env.backupDir);
  await writeIgnored(lib, (await readIgnored(lib)).add(keyOf(e)));
}
export async function clearIgnored(lib: string): Promise<void> { await writeIgnored(lib, new Set()); }

/** Copies items from another library folder that this one does not have. */
export async function importLibrary(from: string, to: string): Promise<number> {
  const have = new Set((await listLibrary(to)).map(keyOf));
  let n = 0;
  for (const e of await listLibrary(from)) {
    if (have.has(keyOf(e))) continue;
    await copyItem(e.path, path.join(to, path.relative(from, e.path)));
    n++;
  }
  return n;
}

const NEW_TEXT: Partial<Record<LibraryKind, (n: string) => string>> = {
  skill: (n) => `---\nname: ${n}\ndescription: Describe when Claude should use this skill.\n---\n\n# ${n}\n\nInstructions go here.\n`,
  agent: (n) => `---\nname: ${n}\ndescription: Describe when to delegate to this agent.\ntools: Read, Grep, Glob\n---\n\nYou are ${n}. Describe your role here.\n`,
  command: (n) => `---\ndescription: What /${n} does\n---\n\nPrompt for /${n}. Use $ARGUMENTS for input.\n`,
  rule: () => 'Rule text goes here.\n',
  instructions: () => '# Project instructions\n\nWhat every coding agent should know about this project.\n',
  'copilot-rule': () => '---\napplyTo: "**"\n---\n\nRule text goes here.\n',
  'copilot-agent': (n) => `---\nname: ${n}\ndescription: Describe when to use this agent.\n---\n\nYou are ${n}. Describe your role here.\n`,
  'copilot-prompt': (n) => `---\ndescription: What /${n} does\n---\n\nPrompt text goes here.\n`,
  'windsurf-rule': () => '---\ntrigger: always_on\n---\n\nRule text goes here.\n',
  'antigravity-rule': () => '---\ntrigger: always_on\n---\n\nRule text goes here.\n',
  'cline-rule': () => 'Rule text goes here.\n',
  'roo-rule': () => 'Rule text goes here.\n',
  'junie-rule': () => 'Rule text goes here.\n',
  'kiro-rule': () => '---\ninclusion: always\n---\n\nRule text goes here.\n',
  'continue-rule': (n) => `---\nname: ${n}\nalwaysApply: true\n---\n\nRule text goes here.\n`,
  'cursor-rule': () => '---\ndescription: When this rule applies\nglobs: []\nalwaysApply: false\n---\n\nRule text goes here.\n',
  'mcp-server': () => '{\n  "command": "npx",\n  "args": ["-y", "package-name"],\n  "env": {}\n}\n',
};
export const CREATABLE = Object.keys(NEW_TEXT) as LibraryKind[];

/** Creates an empty item in the library from a template and returns the file to edit. Never overwrites. */
export async function createInLibrary(kind: LibraryKind, name: string, lib: string): Promise<string> {
  const text = NEW_TEXT[kind];
  if (!text || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error('Use lowercase letters, digits and hyphens.');
  const file = kind === 'mcp-server' ? mcpFile(lib, name)
    : kind === 'instructions' ? path.join(lib, 'instructions', `${name}.md`) : kind === 'skill' ? path.join(lib, 'skills', name, 'SKILL.md')
      : path.join(lib, FILE_SPECS[kind as FileKind].dir, name + FILE_SPECS[kind as FileKind].ext);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text(name), { encoding: 'utf8', flag: 'wx' });
  const ignored = await readIgnored(lib);
  if (ignored.delete(`${kind}:${name}`)) await writeIgnored(lib, ignored);
  return file;
}
