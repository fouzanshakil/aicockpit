import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentItem, ScanContext, Tool } from '../core/types';
import { exists, findNamed, listDir, makeFileItem, parseFrontmatter, parseJsonTolerant, readText, statSafe, walkFiles } from '../core/fsutil';
import { AGENTS_READERS, claudeJson, INSTRUCTION_FILES, mcpFiles, SKILL_FOLDERS, TOOL_FOLDERS, type Env, type FolderSpec } from '../core/tools';
import { editJson } from '../library/io';
import { pluginOf } from '../plugins/plugins';
import { setServerEnabled } from '../library/mcp-format';

/*
 * Turning an item off, in one of two ways:
 *  - 'setting': a documented Claude Code setting. Private to the user, and changes nothing for other tools.
 *  - 'file': the file gets ".off" at the end of its name, so no tool finds it. The text stays where it was.
 */
export const OFF = '.off';
export type SwitchKind = 'setting' | 'file';

const FOLDERS: FolderSpec[] = [
  { tool: 'claude-code', kind: 'rule', ext: '.md', project: ['.claude/rules'], user: [(e) => path.join(e.claudeDir, 'rules')] },
  { tool: 'claude-code', kind: 'agent', ext: '.md', project: ['.claude/agents'], user: [(e) => path.join(e.claudeDir, 'agents')] },
  { tool: 'claude-code', kind: 'command', ext: '.md', project: ['.claude/commands'], user: [(e) => path.join(e.claudeDir, 'commands')] },
  { tool: 'cursor', kind: 'rule', ext: '.mdc', project: ['.cursor/rules'], user: [] },
  ...Object.values(TOOL_FOLDERS),
];

/** Items whose file was turned off by renaming it. */
export async function scanOff(root: string | undefined, ctx: ScanContext): Promise<AgentItem[]> {
  const out: AgentItem[] = [];
  const scope = root ? 'project' as const : 'user' as const;
  const add = async (p: Omit<Parameters<typeof makeFileItem>[0], 'enabled' | 'workspaceRoot'>) => {
    const item = await makeFileItem({ ...p, enabled: 'off', workspaceRoot: root });
    item.meta.off = 'file';
    out.push(item);
  };
  for (const f of INSTRUCTION_FILES) {
    const file = root ? f.project && path.join(root, f.project) : f.user?.(ctx);
    if (!file || !(await statSafe(file + OFF))?.isFile()) continue;
    await add({ tool: f.tool, kind: f.tag === 'cursorrules' ? 'rule' : 'instructions', scope: f.tag.endsWith('.local') ? 'local' : scope, file: file + OFF, name: root ? f.project! : path.basename(file), alsoReadBy: f.tool === 'claude-code' ? [] : f.alsoReadBy });
  }
  for (const f of FOLDERS) {
    for (const dir of root ? f.project.map((d) => path.join(root, d)) : f.user.map((u) => u(ctx))) {
      for (const file of await walkFiles(dir, [f.ext + OFF])) {
        const parts = path.relative(dir, file).split(path.sep);
        if (parts.length > 1 && f.skip?.includes(parts[0])) continue;
        const fm = parseFrontmatter((await readText(file)) ?? '').data;
        await add({ tool: f.tool, kind: f.kind, scope, file, name: String((f.tool !== 'cursor' && fm.name) || path.relative(dir, file).slice(0, -(f.ext + OFF).length)), description: fm.description ? String(fm.description) : undefined, meta: { frontmatter: fm } });
      }
    }
  }
  for (const f of SKILL_FOLDERS) {
    const dir = root ? f.project && path.join(root, f.project) : f.user?.(ctx);
    if (!dir) continue;
    for (const e of await listDir(dir)) {
      const file = path.join(dir, e.name, `SKILL.md${OFF}`);
      const text = await readText(file);
      if (text === undefined || (await exists(path.join(dir, e.name, 'SKILL.md')))) continue;
      const fm = parseFrontmatter(text).data;
      await add({ tool: f.tool, kind: 'skill', scope, file, name: String(fm.name ?? e.name), description: fm.description ? String(fm.description) : undefined, alsoReadBy: f.alsoReadBy, meta: { frontmatter: fm } });
    }
  }
  if (root) {
    for (const [name, tool] of [['CLAUDE.md', 'claude-code'], ['CLAUDE.local.md', 'claude-code'], ['AGENTS.md', 'shared'], ['GEMINI.md', 'gemini']] as [string, Tool][]) {
      for (const file of await findNamed(root, [name + OFF], ctx)) {
        if (path.dirname(file) !== root) await add({ tool, kind: 'instructions', scope: 'nested', file, name: tool === 'claude-code' ? name : path.relative(root, file).slice(0, -OFF.length), alsoReadBy: tool === 'shared' ? AGENTS_READERS : [] });
      }
    }
  }
  return out;
}

/** Glob match as `claudeMdExcludes` uses it: absolute paths with forward slashes, `**`, `*`, `?` and braces. */
export function globMatch(glob: string, file: string): boolean {
  let re = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\' && i + 1 < glob.length) re += glob[++i].replace(/[^\w\s/]/g, '\\$&');
    else if (glob.startsWith('**/', i)) { re += '(?:.*/)?'; i += 2; } else if (glob.startsWith('**', i)) { re += '.*'; i++; } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') { re += '(?:'; depth++; } else if (c === '}' && depth) { re += ')'; depth--; } else if (c === ',' && depth) re += '|';
    else re += c.replace(/[^\w\s/]/g, '\\$&');
  }
  try { return new RegExp(`^${re}$`).test(file.replace(/\\/g, '/')); } catch { return false; }
}
const asGlob = (file: string) => file.replace(/\\/g, '/').replace(/[*?{}[\]()!+@]/g, '\\$&');

interface Layer { file: string; value: any }
const settingsFiles = (root: string | undefined, e: Env) => (root ? [path.join(root, '.claude', 'settings.local.json'), path.join(root, '.claude', 'settings.json')] : [path.join(e.claudeDir, 'settings.json')]);
async function layers(root: string | undefined, e: Env): Promise<Layer[]> {
  return Promise.all(settingsFiles(root, e).map(async (file) => ({ file, value: parseJsonTolerant((await readText(file)) ?? '{}').value ?? {} })));
}
/** How ~/.claude.json names a project. */
const appKey = (root: string) => (process.platform === 'win32' ? root.replace(/\\/g, '/') : root);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** `claudeMdExcludes` covers CLAUDE.md files and Claude's rules; nothing says that it covers AGENTS.md. */
const isExcludable = (i: AgentItem) => i.tool === 'claude-code' && (i.kind === 'instructions' || i.kind === 'rule');

/** What the settings of one level say about an item: a skill state, 'off', or nothing. */
function settingState(i: AgentItem, ls: Layer[]): string | undefined {
  if (i.kind === 'skill' && i.tool === 'claude-code') return ls.map((l) => l.value.skillOverrides?.[i.name]).find((s) => typeof s === 'string');
  if (isExcludable(i)) return ls.some((l) => list(l.value.claudeMdExcludes).some((g) => globMatch(g, i.path))) ? 'off' : undefined;
  if (i.kind === 'agent' && i.tool === 'claude-code') return ls.some((l) => list(l.value.permissions?.deny).includes(`Agent(${i.name})`)) ? 'off' : undefined;
  if (i.kind === 'mcp-server' && i.tool === 'claude-code' && i.scope === 'project') {
    return ls.some((l) => list(l.value.disabledMcpjsonServers).includes(i.name)) ? 'off' : ls.some((l) => list(l.value.enabledMcpjsonServers).includes(i.name)) ? 'on' : undefined;
  }
  return undefined;
}

/**
 * Reads Claude Code's own switches into the items. `meta.offIn` lists tools an item is off in through a setting;
 * `meta.offRoots` lists projects that turn a user-level item off for themselves.
 */
export async function applySettings(items: AgentItem[], roots: string[], ctx: Env): Promise<void> {
  const user = await layers(undefined, ctx);
  const app = parseJsonTolerant((await readText(claudeJson(ctx))) ?? '{}').value;
  const byRoot = new Map<string, Layer[]>();
  for (const r of roots) byRoot.set(r, await layers(r, ctx));
  for (const i of items) {
    if (i.meta.off === 'file') continue;
    const own = i.workspaceRoot ? byRoot.get(i.workspaceRoot) ?? [] : [];
    let s = settingState(i, own) ?? settingState(i, user);
    if (i.kind === 'mcp-server' && i.scope === 'local' && i.workspaceRoot && list(app?.projects?.[appKey(i.workspaceRoot)]?.disabledMcpServers).includes(i.name)) s = 'off';
    if (i.kind === 'skill' && s) i.meta.skillState = s;
    if (s === 'off') { i.meta.offIn = ['claude-code']; i.enabled = 'off'; } else if (s === 'on' && i.kind === 'mcp-server') i.enabled = 'on';
    if (!i.workspaceRoot) {
      const states = roots.map((r) => [r, settingState(i, byRoot.get(r)!)] as const);
      const off = states.filter(([, x]) => x === 'off').map(([r]) => r);
      if (off.length) i.meta.offRoots = off;
      const on = states.filter(([, x]) => x === 'on').map(([r]) => r);
      if (on.length) i.meta.onRoots = on;
    }
  }
}

/** Whether a tool leaves an item out in a project because it was turned off. */
export function isOff(i: AgentItem, tool: Tool, root?: string): boolean {
  if (i.meta.off === 'file') return true;
  if (tool !== 'claude-code') return i.enabled === 'off' && !i.meta.offIn;
  if (root && list(i.meta.offRoots).includes(root)) return true;
  if (root && list(i.meta.onRoots).includes(root)) return false;
  return i.enabled === 'off';
}

/** The ways an item can be turned off; empty when there is no safe way. */
export function switchesFor(i: AgentItem): SwitchKind[] {
  const plugin = pluginOf(i);
  if (plugin) return plugin.by === 'managed' || plugin.elsewhere ? [] : ['setting'];
  // Skipped by its tool for another reason, such as a Cursor rule saved as .md.
  if (i.kind !== 'mcp-server' && i.enabled === 'off' && !i.meta.off && !i.meta.offIn) return [];
  if (i.kind === 'mcp-server') {
    if (i.problems.length) return [];
    if (i.tool === 'claude-code') return i.scope === 'project' || i.scope === 'local' ? ['setting'] : [];
    return ['cline', 'roo', 'kiro', 'opencode', 'codex'].includes(i.tool) ? ['setting'] : [];
  }
  if (!['instructions', 'rule', 'skill', 'agent', 'command'].includes(i.kind)) return [];
  const setting = isExcludable(i) || (i.tool === 'claude-code' && (i.kind === 'skill' || i.kind === 'agent'));
  return setting ? ['setting', 'file'] : ['file'];
}

export interface SwitchEnv extends Env { backupDir: string }
const realRoot = async (i: AgentItem) => i.workspaceRoot && fs.realpath(i.workspaceRoot);

async function rename(i: AgentItem, to: string): Promise<void> {
  const root = await realRoot(i);
  const dir = await fs.realpath(path.dirname(i.path));
  if (root && dir !== root && !dir.startsWith(root + path.sep)) throw new Error(`${path.dirname(i.path)} is a link to ${dir}, outside this project, so it was left alone.`);
  try { await fs.lstat(to); } catch { return fs.rename(i.path, to); }
  throw new Error(`${to} already exists. Remove or rename one of the two files first.`);
}

export async function turnOff(i: AgentItem, how: SwitchKind, env: SwitchEnv): Promise<void> {
  if (i.kind === 'plugin' || !switchesFor(i).includes(how)) throw new Error(`"${i.name}" cannot be turned off here.`);
  if (how === 'file') return rename(i, i.path + OFF);
  if (i.kind === 'mcp-server' && (i.tool !== 'claude-code' || i.scope === 'local')) return switchServer(i, false, env);
  const file = settingsFiles(i.workspaceRoot, env)[0];
  const add = (at: string[], cur: unknown, v: string) => [{ path: at, value: [...list(cur).filter((x) => x !== v), v] }];
  await editJson(file, env.backupDir, (v) => {
    if (i.kind === 'skill') return [{ path: ['skillOverrides', i.name], value: 'off' }];
    if (i.kind === 'agent') return add(['permissions', 'deny'], v.permissions?.deny, `Agent(${i.name})`);
    if (i.kind === 'mcp-server') {
      return [...add(['disabledMcpjsonServers'], v.disabledMcpjsonServers, i.name),
        ...(list(v.enabledMcpjsonServers).includes(i.name) ? [{ path: ['enabledMcpjsonServers'], value: list(v.enabledMcpjsonServers).filter((x) => x !== i.name) }] : [])];
    }
    return add(['claudeMdExcludes'], v.claudeMdExcludes, asGlob(i.path));
  });
}

export async function turnOn(i: AgentItem, env: SwitchEnv): Promise<void> {
  if (i.kind === 'plugin') throw new Error('plugins are switched in plugins/plugins.ts');
  if (i.meta.off === 'file') return rename(i, i.path.slice(0, -OFF.length));
  if (i.kind === 'mcp-server' && (i.tool !== 'claude-code' || i.scope === 'local')) return switchServer(i, true, env);
  const files = settingsFiles(i.workspaceRoot, env);
  await editJson(files[0], env.backupDir, (v) => {
    const drop = (at: string[], cur: unknown, gone: (x: string) => boolean) => (list(cur).some(gone) ? [{ path: at, value: list(cur).filter((x) => !gone(x)) }] : []);
    if (i.kind === 'skill') return v.skillOverrides?.[i.name] !== undefined ? [{ path: ['skillOverrides', i.name], value: undefined }] : [];
    if (i.kind === 'agent') return drop(['permissions', 'deny'], v.permissions?.deny, (x) => x === `Agent(${i.name})`);
    if (i.kind === 'mcp-server') return drop(['disabledMcpjsonServers'], v.disabledMcpjsonServers, (x) => x === i.name);
    // Only the entry for exactly this file; a wider pattern may cover other files as well.
    return drop(['claudeMdExcludes'], v.claudeMdExcludes, (x) => x === asGlob(i.path) || x === i.path);
  });
  // Another settings file may still turn it off.
  const user = i.workspaceRoot ? settingsFiles(undefined, env) : [];
  const left: Layer[] = [];
  for (const file of [...files, ...user]) left.push({ file, value: parseJsonTolerant((await readText(file)) ?? '{}').value ?? {} });
  const still = left.find((l) => settingState(i, [l]) === 'off');
  if (!still) return;
  if (i.kind === 'skill' && i.workspaceRoot) { await editJson(files[0], env.backupDir, () => [{ path: ['skillOverrides', i.name], value: 'on' }]); return; }
  throw new Error(`${still.file} also turns "${i.name}" off. Change it there.`);
}

async function switchServer(i: AgentItem, on: boolean, env: SwitchEnv): Promise<void> {
  if (i.tool === 'claude-code') {
    const at = ['projects', appKey(i.workspaceRoot!), 'disabledMcpServers'];
    await editJson(claudeJson(env), env.backupDir, (v) => [{ path: at, value: [...list(v.projects?.[at[1]]?.disabledMcpServers).filter((x) => x !== i.name), ...(on ? [] : [i.name])] }]);
    return;
  }
  const f = mcpFiles(i.workspaceRoot, env).find((m) => m.tool === i.tool && m.file === i.path) ?? mcpFiles(i.workspaceRoot, env).find((m) => m.tool === i.tool);
  if (!f) throw new Error(`The config of "${i.name}" was not found.`);
  await setServerEnabled(f, i.name, on, env.backupDir);
}
