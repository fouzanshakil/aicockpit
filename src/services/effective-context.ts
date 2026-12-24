import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentItem, Tool } from '../core/types';
import { asStringList } from '../core/fsutil';
import { REAL_TOOLS } from '../core/tools';
import { pluginOf } from '../plugins/plugins';
import { isOff, OFF } from './switches';

const ZED_ORDER = ['.rules', '.cursorrules', '.windsurfrules', '.clinerules', '.github/copilot-instructions.md', 'AGENT.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];

/** Tools worth showing: Claude Code and Cursor, and any other tool with files of its own here. */
export function toolsInUse(items: AgentItem[], root: string): Tool[] {
  const own = new Set(items.filter((i) => (!i.workspaceRoot || i.workspaceRoot === root) && ['instructions', 'rule', 'skill'].includes(i.kind)).map((i) => i.tool));
  return REAL_TOOLS.filter((t) => t === 'claude-code' || t === 'cursor' || own.has(t));
}

export type Section = 'start' | 'later' | 'skill' | 'agent';
export const SECTIONS: Record<Section, { label: string; hint: string }> = {
  start: { label: 'Read at the start', hint: 'in this order' },
  later: { label: 'Read later', hint: 'when it applies' },
  skill: { label: 'Skills', hint: 'read when used' },
  agent: { label: 'Subagents', hint: 'run when needed' },
};

export interface ContextEntry {
  /** Place in the reading order, from 1; 0 for skills, subagents and items that are not used. */
  order: number;
  item: AgentItem;
  section: Section;
  /** When the tool reads it. */
  how: string;
  /** 'superseded' covers replaced and skipped items. */
  state: 'used' | 'superseded' | 'off';
  /** Why it is not used: a few words for the list, and a sentence with the detail. */
  reason?: string;
  detail?: string;
  /** The item that is used instead. */
  by?: AgentItem;
  /** Something the tool's documentation leaves open. */
  warn?: string;
}

/** What each tool does when files disagree, from its documentation (December 2026). */
export const COMBINE_NOTE: Partial<Record<Tool, string>> = {
  'claude-code': 'Numbered files are all read. Later ones add to earlier ones and do not replace them.',
  cursor: 'Numbered files are all used. If two disagree, project rules win over user rules.',
  copilot: 'Numbered files are all used. Copilot does not document which one wins.',
  codex: 'Numbered files are all joined in this order. If two disagree, the later one wins.',
  gemini: 'Numbered files are all joined in this order.',
  antigravity: 'Numbered files are all used. Rules do not replace each other.',
  windsurf: 'Numbered files are all used.',
  cline: 'Numbered files are all used. If two disagree, project rules win over global rules.',
  roo: 'Numbered files are all used. If two disagree, project rules win over global rules.',
  kiro: 'Numbered files are all used. If two disagree, project steering wins over global steering.',
  junie: 'Global and project guidelines are used together. If two disagree, the project wins.',
  zed: 'Only the first project file that Zed finds is used. It wins over your personal AGENTS.md.',
  opencode: 'Numbered files are all used.',
  continue: 'Numbered files are all joined in alphabetical order.',
  amp: 'Numbered files are all used. Amp reads one file per folder.',
};

type Fm = Record<string, unknown>;
const fmOf = (i: AgentItem): Fm => (i.meta.frontmatter as Fm | undefined) ?? {};
/** Path inside the project, without the ending that turns a file off. */
export const relOf = (i: AgentItem) => {
  const p = i.workspaceRoot ? path.relative(i.workspaceRoot, i.path) : i.path;
  const s = p.split(path.sep).join('/');
  return i.meta.off === 'file' ? s.slice(0, -OFF.length) : s;
};
const where = (i: AgentItem) => (i.workspaceRoot ? relOf(i) : `your user-level ${i.kind === 'skill' ? path.basename(path.dirname(i.path)) : path.basename(i.path)}`);

/** When a rule is read, going by its header. */
function ruleWhen(i: AgentItem): { later: boolean; how: string } {
  const fm = fmOf(i);
  const at = i.tool === 'claude-code' ? asStringList(fm.paths)
    : asStringList(fm.globs) ?? asStringList(fm.applyTo) ?? asStringList(fm.paths) ?? asStringList(fm.fileMatchPattern);
  const always = i.tool === 'claude-code' ? !at?.length : i.enabled === 'on' || (i.enabled === 'off' && !fm.globs && !fm.applyTo && !fm.trigger && !fm.inclusion && fm.alwaysApply !== false);
  if (always) return { later: false, how: 'always' };
  if (at?.length) return { later: true, how: `for ${at.join(', ')}` };
  if (fm.regex) return { later: true, how: `when a file contains ${String(fm.regex)}` };
  if (fm.trigger === 'manual' || fm.inclusion === 'manual' || !fm.description) return { later: true, how: 'only when you mention it' };
  return { later: true, how: 'when the agent finds its description relevant' };
}

function skillWhen(i: AgentItem, tool: Tool): string {
  const fm = fmOf(i);
  const own = ['claude-code', 'cursor', 'zed'].includes(tool);
  const state = tool === 'claude-code' ? i.meta.skillState : undefined;
  if (state === 'user-invocable-only' || (own && fm['disable-model-invocation'] === true)) return `only when you type /${i.name}`;
  if (tool === 'claude-code' && fm['user-invocable'] === false) return 'when a task matches its description';
  const paths = tool === 'claude-code' || tool === 'cursor' ? asStringList(fm.paths) : undefined;
  if (paths?.length) return `for ${paths.join(', ')}, or when you type /${i.name}`;
  if (state === 'name-only') return `when its name fits the task, or when you type /${i.name}`;
  return `when a task matches its description${tool === 'claude-code' || tool === 'cursor' ? `, or when you type /${i.name}` : ''}`;
}

/**
 * Which of two skills with the same name a tool uses: the lower number. Undefined where the tool's documentation
 * does not say, and then neither is shown as superseded.
 */
function skillRank(tool: Tool, i: AgentItem): number | undefined {
  const user = !i.workspaceRoot;
  const dir = path.dirname(path.dirname(i.path)).split(path.sep).join('/');
  const from = i.tool === 'claude-code' ? 'claude' : i.tool === 'shared' ? 'agents' : dir.endsWith('/agents/skills') ? 'config-agents' : 'own';
  const at = (...order: string[]) => { const n = order.indexOf(`${user ? 'user' : 'project'} ${from}`); return n < 0 ? undefined : n; };
  switch (tool) {
    case 'claude-code': return at('user claude', 'project claude');
    case 'gemini': return at('project agents', 'project own', 'user agents', 'user own');
    case 'antigravity': return at('project agents', 'user own', 'user agents');
    case 'cline': return user ? 0 : 1;
    case 'kiro': return at('project own', 'project agents', 'user own', 'user agents');
    case 'junie': case 'zed': return user ? 1 : 0;
    case 'opencode': return at('project own', 'user own', 'project agents', 'user agents', 'project claude', 'user claude');
    case 'amp': return at('user config-agents', 'user agents', 'user own', 'project agents', 'project claude', 'user claude');
    default: return undefined;
  }
}

/** When two plugins have the same name, Claude Code loads one from a marketplace before a folder or claude.ai. */
const pluginRank = (i: AgentItem) => ({ marketplace: 0, 'skills-dir': i.workspaceRoot ? 2 : 1, synced: 3 })[pluginOf(i)!.origin];

/** The skills, commands and subagents that plugins bring to Claude Code. A plugin that is not loaded is one row. */
function pluginEntries(here: AgentItem[], root: string): ContextEntry[] {
  const rows = here.filter((i) => pluginOf(i) && !pluginOf(i)!.elsewhere);
  // The project's own row knows more than the one for all projects.
  const mine = rows.filter((i) => i.workspaceRoot || !rows.some((o) => o.workspaceRoot === root && pluginOf(o)!.id === pluginOf(i)!.id));
  const on = mine.filter((i) => i.enabled === 'on' && !pluginOf(i)!.missing);
  const out: ContextEntry[] = [];
  for (const i of mine) {
    const m = pluginOf(i)!;
    const by = on.find((o) => o !== i && pluginOf(o)!.prefix === m.prefix && pluginRank(o) < pluginRank(i));
    if (!on.includes(i) || by) {
      const whole = { order: 0, item: i, section: 'skill' as const, how: '' };
      out.push(i.enabled === 'off' ? { ...whole, state: 'off', reason: 'plugin, turned off' }
        : by ? { ...whole, state: 'superseded', reason: `plugin, the one from ${pluginOf(by)!.from} wins`, detail: `Another plugin has the same name: ${pluginOf(by)!.id}.`, by }
          : { ...whole, state: 'superseded', reason: 'plugin, not installed here', detail: i.problems[0] });
      continue;
    }
    for (const p of m.parts) {
      if (p.kind !== 'skill' && p.kind !== 'command' && p.kind !== 'agent') continue;
      const item: AgentItem = {
        ...i, id: `${i.id}/${p.kind}/${p.name}`, kind: p.kind, scope: 'plugin', name: `${m.prefix}:${p.name}`, path: p.path, workspaceRoot: undefined,
        description: p.description, sizeBytes: p.bytes, problems: [], enabled: 'on', meta: { frontmatter: p.frontmatter ?? {} },
      };
      const how = p.kind === 'agent' ? 'when a task matches its description' : p.kind === 'skill' ? skillWhen(item, 'claude-code') : `command, when you type /${item.name}`;
      out.push({ order: 0, item, section: p.kind === 'agent' ? 'agent' : 'skill', how, state: 'used' });
    }
  }
  return out;
}

/**
 * What a tool uses in a project and in which order, worked out from its documentation. Files that the tool leaves
 * out because of another one stay in the list as 'superseded', and items that were turned off as 'off'.
 */
export function effectiveContext(items: AgentItem[], root: string, tool: Tool): ContextEntry[] {
  const here = items.filter((i) => !i.workspaceRoot || i.workspaceRoot === root);
  const mine = here.filter((i) => i.tool === tool || i.alsoReadBy.includes(tool));
  const out: ContextEntry[] = [];
  const add = (list: AgentItem[], section: Section, how: string | ((i: AgentItem) => string)) => {
    for (const item of list) {
      const skipped = item.problems.find((p) => p.startsWith('Ignored by'));
      const state = isOff(item, tool, root) && !skipped ? 'off' : skipped ? 'superseded' : 'used';
      out.push({ order: 0, item, section, how: typeof how === 'string' ? how : how(item), state, reason: state === 'off' ? 'turned off' : skipped && 'skipped', detail: skipped });
    }
  };
  const byPath = (l: AgentItem[]) => [...l].sort((a, b) => a.path.localeCompare(b.path));
  const pick = (kind: AgentItem['kind'], ...scopes: AgentItem['scope'][]) => byPath(mine.filter((i) => i.kind === kind && scopes.includes(i.scope)));
  const rules = (...scopes: AgentItem['scope'][]) => {
    const all = pick('rule', ...scopes).map((i) => ({ i, w: ruleWhen(i) }));
    add(all.filter((r) => !r.w.later).map((r) => r.i), 'start', 'always');
    add(all.filter((r) => r.w.later).map((r) => r.i), 'later', (i) => ruleWhen(i).how);
  };
  /** Files of another tool that this one reads in some cases. */
  const borrowed = (...files: string[]) => files.flatMap((f) => here.filter((i) => i.workspaceRoot && !mine.includes(i) && i.scope !== 'nested' && relOf(i) === f));
  const drop = (list: AgentItem[], by: AgentItem | undefined, why = 'Replaced by') => {
    if (!by) return;
    for (const e of out) {
      if (!list.includes(e.item) || e.item === by || e.state !== 'used') continue;
      const winner = by.kind === 'instructions' || by.kind !== e.item.kind ? (by.kind === 'instructions' ? relOf(by) : by.kind) : by.workspaceRoot === e.item.workspaceRoot ? where(by) : `${by.workspaceRoot ? 'project' : 'user'} copy`;
      Object.assign(e, { state: 'superseded', reason: `${winner} wins`, detail: `${why} ${where(by)}.`, by });
    }
  };
  const live = (i: AgentItem) => out.some((e) => e.item === i && e.state === 'used');
  const folder = (i: AgentItem) => path.dirname(i.path);

  // Instructions and rules, in reading order.
  const nested = pick('instructions', 'nested');
  if (tool === 'cursor') {
    rules('user'); rules('project');
    add(pick('instructions', 'project'), 'start', 'always');
  } else if (tool === 'roo') {
    rules('user');
    add(pick('instructions', 'user', 'project'), 'start', 'always');
    rules('project');
  } else if (tool === 'continue') {
    const all = mine.filter((i) => i.kind === 'rule').sort((a, b) => path.basename(a.path).localeCompare(path.basename(b.path)));
    add(all.filter((i) => !ruleWhen(i).later), 'start', 'always');
    add(all.filter((i) => ruleWhen(i).later), 'later', (i) => ruleWhen(i).how);
  } else {
    if (tool === 'opencode') add(here.filter((i) => !i.workspaceRoot && i.tool === 'claude-code' && i.kind === 'instructions'), 'start', 'always');
    add(pick('instructions', 'user'), 'start', 'always');
    rules('user');
    if (tool === 'zed') {
      const found = ZED_ORDER.flatMap((f) => here.filter((i) => i.workspaceRoot && i.scope !== 'nested' && relOf(i) === f));
      add(found, 'start', 'always');
      drop(found, found.find(live), 'Zed stops at the first file it finds, which is');
    } else {
      add(pick('instructions', 'project'), 'start', 'always');
      if (tool === 'opencode' || tool === 'amp') add(borrowed('CLAUDE.md'), 'start', 'always');
      if (tool === 'copilot') add(borrowed('CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md'), 'start', 'always, in Copilot CLI only');
    }
    rules('project');
    add(pick('instructions', 'local'), 'start', 'always');
  }
  add(nested, 'later', (i) => `for files in ${path.dirname(relOf(i))}/`);

  // Files that a tool leaves out because of another one.
  const instr = out.filter((e) => e.item.kind === 'instructions').map((e) => e.item);
  if (tool === 'claude-code') {
    const own = instr.find((i) => i.tool === tool && (i.scope === 'project' || i.scope === 'local') && live(i));
    drop(instr.filter((i) => i.tool === 'shared'), own, 'Claude Code reads AGENTS.md only in a project without a CLAUDE.md. This project has');
    if (!own && instr.some((i) => i.tool === tool && i.scope !== 'user' && i.scope !== 'nested' && i.meta.off !== 'file')) {
      for (const e of out) if (e.item.tool === 'shared' && e.state === 'used' && e.item.kind === 'instructions') e.warn = 'the docs do not say whether AGENTS.md is read when CLAUDE.md is turned off in the settings';
    }
  }
  if (tool === 'codex') {
    for (const o of instr.filter((i) => path.basename(relOf(i)) === 'AGENTS.override.md' && live(i))) drop(instr.filter((i) => folder(i) === folder(o)), o);
  }
  if (tool === 'windsurf') {
    const old = (i: AgentItem) => i.path.includes(`${path.sep}.windsurf${path.sep}`) || i.path.includes(`${path.sep}.codeium${path.sep}`);
    const globals = instr.filter((i) => path.basename(relOf(i)) === 'global_rules.md');
    for (const o of globals.filter((i) => !old(i) && live(i))) drop(globals.filter((i) => old(i) && i.workspaceRoot === o.workspaceRoot), o);
  }
  if (tool === 'roo') drop(instr.filter((i) => relOf(i) === '.roorules'), out.find((e) => e.item.kind === 'rule' && e.item.workspaceRoot && e.state === 'used')?.item, 'Roo Code reads this only when .roo/rules is empty, and it has');
  if (tool === 'opencode') {
    drop(instr.filter((i) => i.tool === 'claude-code' && !i.workspaceRoot), instr.find((i) => i.tool === tool && !i.workspaceRoot && live(i)));
    drop(instr.filter((i) => i.tool === 'claude-code' && i.workspaceRoot), instr.find((i) => relOf(i) === 'AGENTS.md' && live(i)));
  }
  if (tool === 'amp') drop(instr.filter((i) => i.tool === 'claude-code'), instr.find((i) => relOf(i) === 'AGENTS.md' && live(i)));
  if (tool === 'junie' && instr.some((i) => relOf(i) === '.junie/AGENTS.md' && live(i))) {
    for (const e of out) if (e.item.workspaceRoot && e.state === 'used' && relOf(e.item) !== '.junie/AGENTS.md' && e.item.scope !== 'nested') e.warn = 'Junie looks for .junie/AGENTS.md first, and its docs do not say whether this is read too';
  }

  // Skills, and the older command files that Claude Code treats the same way.
  const byName = (l: AgentItem[]) => [...l].sort((a, b) => a.name.localeCompare(b.name) || (skillRank(tool, a) ?? 0) - (skillRank(tool, b) ?? 0));
  const skills = byName(mine.filter((i) => i.kind === 'skill'));
  add(skills, 'skill', (i) => skillWhen(i, tool));
  if (tool === 'claude-code') {
    const commands = byName(mine.filter((i) => i.kind === 'command'));
    add(commands, 'skill', (i) => `command, when you type /${i.name}`);
    for (const c of commands) drop([c], skills.find((s) => s.name === c.name && live(s)), 'A skill with the same name is used:');
    const agents = byName(mine.filter((i) => i.kind === 'agent'));
    add(agents, 'agent', 'when a task matches its description');
    for (const a of agents.filter((x) => x.scope === 'user')) drop([a], agents.find((x) => x.name === a.name && x.scope === 'project' && live(x)), 'The project has its own:');
  }
  for (const name of new Set(skills.map((s) => s.name))) {
    const same = skills.filter((s) => s.name === name && live(s));
    if (same.length < 2) continue;
    const ranks = same.map((s) => skillRank(tool, s));
    const best = Math.min(...ranks.map((r) => r ?? Infinity));
    const known = !ranks.includes(undefined);
    const winners = known ? same.filter((_s, k) => ranks[k] === best) : same;
    if (known) drop(same.filter((s) => !winners.includes(s)), winners[0], 'Another skill has the same name, and this tool uses');
    if (winners.length > 1) {
      for (const e of out) if (winners.includes(e.item)) e.warn = tool === 'codex' ? 'another skill has this name, and Codex lists both' : 'another skill has this name, and the docs do not say which one wins';
    }
  }

  if (tool === 'claude-code') out.push(...pluginEntries(here, root));

  const sorted = (Object.keys(SECTIONS) as Section[]).flatMap((s) => out.filter((e) => e.section === s));
  // Show a replaced item right after the one that replaced it.
  for (const e of out.filter((x) => x.by && x.section === 'start')) {
    sorted.splice(sorted.indexOf(e), 1);
    sorted.splice(sorted.findIndex((x) => x.item === e.by) + 1, 0, e);
  }
  let n = 0;
  for (const e of sorted) if (e.state === 'used' && (e.section === 'start' || e.section === 'later')) e.order = ++n;
  return sorted;
}

export function renderContext(entries: ContextEntry[], tool: string, root: string, note?: string): string {
  const head = `# What ${tool} uses in ${root}\n\n`;
  if (!entries.length) return head + 'Nothing found.\n';
  const parts = (Object.keys(SECTIONS) as Section[]).flatMap((s) => {
    const list = entries.filter((e) => e.section === s);
    if (!list.length) return [];
    const lines = list.map((e) => {
      const lead = e.order ? `${e.order}.` : '-';
      if (e.state !== 'used') return `- ~~\`${e.item.path}\`~~ not used: ${e.detail ?? e.reason}`;
      return `${lead} \`${e.item.path}\` (${e.item.sizeBytes} B): ${e.how}${e.warn ? ` ⚠ ${e.warn}` : ''}${e.item.sizeBytes > LARGE_CONTEXT_BYTES ? ' ⚠ large file' : ''}`;
    });
    return [`## ${SECTIONS[s].label} (${SECTIONS[s].hint})\n\n${s === 'start' && note ? `${note}\n\n` : ''}${lines.join('\n')}\n`];
  });
  return head + parts.join('\n');
}

export interface ContextNote { entry: ContextEntry; warnings: string[] }

/**
 * Adds warnings to each entry that is used: a very large file, or a file that is the same file on disk as an
 * earlier entry (for example CLAUDE.md symlinked to .claude/CLAUDE.md), which would be loaded twice.
 */
export async function annotateContext(entries: ContextEntry[], realpath: (p: string) => Promise<string> = defaultRealpath): Promise<ContextNote[]> {
  const firstAt = new Map<string, number>();
  const real = new Map<ContextEntry, string>();
  for (const e of entries) real.set(e, await realpath(e.item.path).catch(() => e.item.path));
  return entries.map((entry) => {
    const warnings: string[] = [];
    if (entry.state !== 'used') return { entry, warnings };
    if (entry.item.sizeBytes > LARGE_CONTEXT_BYTES) warnings.push(`large file (${Math.round(entry.item.sizeBytes / 1000)} KB)`);
    if (entry.order) {
      const prev = firstAt.get(real.get(entry)!);
      if (prev !== undefined) warnings.push(`same file as #${prev}, loaded twice`);
      else firstAt.set(real.get(entry)!, entry.order);
    }
    // One skill that is linked into two folders is not a conflict.
    const twin = entry.section === 'skill' && entries.every((e) => e.item.name !== entry.item.name || e.section !== 'skill' || e.state !== 'used' || real.get(e) === real.get(entry));
    if (entry.warn && !twin) warnings.push(entry.warn);
    return { entry, warnings };
  });
}

export const LARGE_CONTEXT_BYTES = 40_000;

/** Bytes of the files that are read at the start of every session. */
export function alwaysLoadedBytes(entries: ContextEntry[]): number {
  return entries.filter((e) => e.section === 'start' && e.state === 'used').reduce((n, e) => n + e.item.sizeBytes, 0);
}

function defaultRealpath(p: string): Promise<string> { return fs.realpath(p); }
