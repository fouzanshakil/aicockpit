import * as vscode from 'vscode';
import * as path from 'path';
import { placeNote, type Plugin, type PluginSet } from '../plugins/plugins';
import { copiesOf, stateOf, supports } from '../library/library';
import { keyOf, LIBRARY_KINDS, LIBRARY_LABEL, type Installed, type LibraryEntry, type LibraryKind, type State, type Target } from '../library/types';

export type LibNode =
  | { t: 'kind'; kind: LibraryKind; target?: Target }
  | { t: 'entry'; entry: LibraryEntry }
  | { t: 'target'; target: Target }
  /** One item in one place: the row with the checkbox. */
  | { t: 'use'; entry: LibraryEntry; target: Target }
  /** Claude plugins are not copied into the library; these rows only show and switch them. */
  | { t: 'plugins'; target?: Target }
  | { t: 'plugin'; plugin: Plugin }
  | { t: 'pluginUse'; plugin: Plugin; target: Target };

export interface LibraryState {
  entries: LibraryEntry[];
  targets: { target: Target; installed: Installed[] }[];
  plugins: PluginSet;
}

const ICON: Record<LibraryKind, string> = {
  skill: 'sparkle', 'mcp-server': 'plug', agent: 'robot', command: 'terminal', rule: 'law', hook: 'zap', 'output-style': 'paintcan', 'cursor-rule': 'edit',
  instructions: 'book', 'copilot-rule': 'edit', 'copilot-agent': 'robot', 'copilot-prompt': 'terminal', 'windsurf-rule': 'edit', 'cline-rule': 'edit', 'roo-rule': 'edit',
  'kiro-rule': 'edit', 'antigravity-rule': 'edit', 'junie-rule': 'edit', 'continue-rule': 'edit',
};
export const targetLabel = (t: Target) => (t.root ? path.basename(t.root) : 'All projects (user level)');
const targetId = (t: Target) => t.root ?? '~';

export class LibraryTreeProvider implements vscode.TreeDataProvider<LibNode> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  mode: 'item' | 'project' = 'item';
  state: LibraryState | undefined;

  set(state: LibraryState | undefined) { this.state = state; this.emitter.fire(); }
  setMode(m: 'item' | 'project') { this.mode = m; this.emitter.fire(); }
  installedIn(t: Target): Installed[] { return this.state?.targets.find((x) => targetId(x.target) === targetId(t))?.installed ?? []; }
  stateIn(e: LibraryEntry, t: Target): State { return stateOf(e, this.installedIn(t)); }

  getTreeItem(n: LibNode): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    const s = this.state!;
    if (n.t === 'kind') {
      const ti = new vscode.TreeItem(LIBRARY_LABEL[n.kind], n.target ? Collapsed : Expanded);
      const all = s.entries.filter((e) => e.kind === n.kind);
      ti.description = n.target ? `${all.filter((e) => this.stateIn(e, n.target!) !== 'absent').length} of ${all.length}` : String(all.length);
      ti.iconPath = new vscode.ThemeIcon(ICON[n.kind]);
      ti.id = `kind:${n.kind}:${n.target ? targetId(n.target) : ''}`;
      return ti;
    }
    if (n.t === 'plugins') {
      const ti = new vscode.TreeItem('Claude Plugins', n.target ? Collapsed : Expanded);
      const all = s.plugins.plugins.filter((p) => !n.target || s.plugins.fits(p, n.target.root));
      ti.description = n.target ? `${all.filter((p) => s.plugins.loads(p, n.target!.root)).length} of ${all.length}` : String(all.length);
      ti.tooltip = 'Plugins installed in Claude Code. They stay in their marketplaces and are not copied into the library.';
      ti.iconPath = new vscode.ThemeIcon('extensions');
      ti.contextValue = 'libPlugins';
      ti.id = `plugins:${n.target ? targetId(n.target) : ''}`;
      return ti;
    }
    if (n.t === 'plugin') {
      const used = s.targets.filter(({ target }) => s.plugins.loads(n.plugin, target.root)).length;
      const ti = new vscode.TreeItem(n.plugin.name, Collapsed);
      ti.description = `${used ? `on in ${used}` : 'off'} · ${n.plugin.from}`;
      ti.tooltip = [n.plugin.id, n.plugin.description].filter(Boolean).join('\n\n');
      ti.iconPath = new vscode.ThemeIcon('extensions');
      ti.contextValue = 'libPlugin';
      ti.id = `plugin:${n.plugin.id}`;
      return ti;
    }
    if (n.t === 'pluginUse') {
      const byItem = this.mode === 'item';
      const on = s.plugins.loads(n.plugin, n.target.root);
      const ti = new vscode.TreeItem(byItem ? targetLabel(n.target) : n.plugin.name, None);
      ti.description = placeNote(s.plugins, n.plugin, n.target.root);
      ti.tooltip = byItem ? n.target.root ?? 'Used in every project that does not turn it off' : n.plugin.description ?? n.plugin.id;
      ti.checkboxState = on ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
      ti.contextValue = 'libPluginUse';
      ti.id = `pluginUse:${this.mode}:${n.plugin.id}:${targetId(n.target)}`;
      return ti;
    }
    if (n.t === 'target') {
      const ti = new vscode.TreeItem(targetLabel(n.target), Collapsed);
      ti.description = String(s.entries.filter((e) => this.stateIn(e, n.target) !== 'absent').length);
      ti.tooltip = n.target.root ?? 'Your own setup for Claude Code and other tools, used in every project';
      ti.iconPath = new vscode.ThemeIcon(n.target.root ? 'folder' : 'account');
      ti.contextValue = n.target.root ? 'libTarget' : 'libTargetUser';
      ti.id = `target:${targetId(n.target)}`;
      return ti;
    }
    if (n.t === 'entry') {
      const e = n.entry;
      const states = s.targets.map((t) => this.stateIn(e, t.target));
      const used = states.filter((x) => x !== 'absent').length;
      const differs = states.filter((x) => x === 'differs').length;
      const ti = new vscode.TreeItem(e.name, Collapsed);
      ti.description = `${used ? `in ${used}` : 'not used'}${differs ? ` · ${differs} different` : ''}`;
      ti.tooltip = [e.name, e.description, e.path, ...e.problems.map((p) => `⚠ ${p}`)].filter(Boolean).join('\n\n');
      ti.iconPath = new vscode.ThemeIcon(e.problems.length ? 'warning' : ICON[e.kind]);
      ti.contextValue = 'libEntry';
      ti.id = `entry:${keyOf(e)}`;
      return ti;
    }
    const st = this.stateIn(n.entry, n.target);
    const byItem = this.mode === 'item';
    const ti = new vscode.TreeItem(byItem ? targetLabel(n.target) : n.entry.name, None);
    const places = copiesOf(n.entry, this.installedIn(n.target)).flatMap((c) => (c.where ? [c.where] : []));
    ti.description = [[...new Set(places)].join(', '), st === 'differs' ? 'different from the library' : '', copiesOf(n.entry, this.installedIn(n.target)).some((c) => c.off) ? 'turned off there' : ''].filter(Boolean).join(' · ');
    ti.tooltip = [byItem ? n.target.root ?? 'Used in every project' : n.entry.description ?? n.entry.name, st === 'differs' ? 'This copy is different from the one in the library. Right-click to choose which version to keep.' : ''].filter(Boolean).join('\n\n');
    ti.checkboxState = st === 'absent' ? vscode.TreeItemCheckboxState.Unchecked : vscode.TreeItemCheckboxState.Checked;
    if (st === 'differs') ti.iconPath = new vscode.ThemeIcon('diff');
    ti.contextValue = `libUse.${st}`;
    ti.id = `use:${this.mode}:${keyOf(n.entry)}:${targetId(n.target)}`;
    return ti;
  }

  getChildren(n?: LibNode): LibNode[] {
    const s = this.state;
    if (!s) return [];
    const kinds = LIBRARY_KINDS.filter((k) => s.entries.some((e) => e.kind === k));
    const plugins = s.plugins.plugins;
    if (!n) {
      if (!s.entries.length && !plugins.length) return [];
      if (this.mode === 'project') return s.targets.map(({ target }) => ({ t: 'target', target }));
      return [...kinds.map((kind): LibNode => ({ t: 'kind', kind })), ...(plugins.length ? [{ t: 'plugins' as const }] : [])];
    }
    if (n.t === 'target') {
      return [...kinds.filter((k) => supports(k, n.target)).map((kind): LibNode => ({ t: 'kind', kind, target: n.target })),
        ...(plugins.some((p) => s.plugins.fits(p, n.target.root)) ? [{ t: 'plugins' as const, target: n.target }] : [])];
    }
    if (n.t === 'plugins') return plugins.flatMap((plugin): LibNode[] => (!n.target ? [{ t: 'plugin', plugin }] : s.plugins.fits(plugin, n.target.root) ? [{ t: 'pluginUse', plugin, target: n.target }] : []));
    if (n.t === 'plugin') return s.targets.filter(({ target }) => s.plugins.fits(n.plugin, target.root)).map(({ target }) => ({ t: 'pluginUse', plugin: n.plugin, target }));
    if (n.t === 'kind') {
      return s.entries.filter((e) => e.kind === n.kind).map((entry) => (n.target ? { t: 'use', entry, target: n.target } : { t: 'entry', entry }));
    }
    if (n.t === 'entry') return s.targets.filter(({ target }) => supports(n.entry.kind, target)).map(({ target }) => ({ t: 'use', entry: n.entry, target }));
    return [];
  }
}
