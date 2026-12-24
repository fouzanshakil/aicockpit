import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import type { AgentItem, Kind } from '../core/types';
import { relOf } from '../services/effective-context';
import { GIT_LABEL, type GitStatus } from '../services/git-status';
import { switchesFor } from '../services/switches';
import { pluginNote, pluginOf } from '../plugins/plugins';
import { PART_LABEL, type PluginPart } from '../plugins/parts';
import { DIM, dimUri } from './dimmed';
import { GLOBAL, KIND_LABEL, KIND_ORDER, Store, TOOL_LABEL } from '../core/store';

type Node =
  | { t: 'project'; key: string }
  /** Projects without agent files, kept out of the way in one folded row. */
  | { t: 'empty'; keys: string[] }
  /** Offers to look for projects, until the user has chosen where to look. */
  | { t: 'find' }
  | { t: 'pkind'; key: string; kind: Kind }
  | { t: 'item'; item: AgentItem }
  /** Something that a plugin brings along. */
  | { t: 'part'; part: PluginPart; plugin: AgentItem };

const KIND_ICON: Record<Kind, string> = {
  instructions: 'book', rule: 'law', skill: 'sparkle', agent: 'robot', command: 'terminal',
  'mcp-server': 'plug', hook: 'zap', settings: 'settings-gear', plugin: 'extensions', 'output-style': 'paintcan',
};

const PART_ICON: Record<PluginPart['kind'], string> = {
  skill: 'sparkle', command: 'terminal', agent: 'robot', hook: 'zap', 'mcp-server': 'plug', 'lsp-server': 'symbol-method', 'output-style': 'paintcan', other: 'file',
};

/** Project items with more settings than on and off: Claude skills, and .mcp.json servers that need approval. */
export const hasStates = (i: AgentItem) => i.tool === 'claude-code' && !!i.workspaceRoot && i.meta.off !== 'file' && (i.kind === 'skill' || (i.kind === 'mcp-server' && i.scope === 'project'));

/** What the Projects view knows about the projects besides their items. */
export interface ProjectInfo {
  /** Folders of this window. */
  open: Set<string>;
  /** Projects the user added one by one. */
  added: Set<string>;
  /** False until the user has chosen folders to look for projects in. */
  finding: boolean;
}

const tilde = (p: string) => { const h = os.homedir(); return p === h || p.startsWith(h + path.sep) ? `~${p.slice(h.length)}` : p; };

/** The Projects view: every project, and inside each one the agent files that belong to it. */
export class AgentTreeProvider implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  info: ProjectInfo = { open: new Set(), added: new Set(), finding: true };
  constructor(private store: Store) { store.onDidChange(() => this.emitter.fire()); }
  refresh() { this.emitter.fire(); }

  getTreeItem(n: Node): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    if (n.t === 'find') {
      const ti = new vscode.TreeItem('Find all projects on this computer...', None);
      ti.tooltip = 'Looks for git repos and folders with agent files, after asking you where to look';
      ti.iconPath = new vscode.ThemeIcon('search');
      ti.command = { command: 'aicockpit.addScanFolder', title: 'Find Projects' };
      return ti;
    }
    if (n.t === 'empty') {
      const ti = new vscode.TreeItem('Projects without agent files', Collapsed);
      ti.description = String(n.keys.length);
      ti.iconPath = new vscode.ThemeIcon('folder');
      ti.id = 'empty';
      return ti;
    }
    if (n.t === 'project') {
      const count = this.store.byProject(n.key).length;
      if (n.key === GLOBAL) {
        const ti = new vscode.TreeItem('Global (user-level)', Expanded);
        ti.description = String(count);
        ti.tooltip = 'Your own setup for Claude Code and other tools, used in every project';
        ti.iconPath = new vscode.ThemeIcon('account');
        ti.contextValue = 'projectUser';
        ti.id = 'project:';
        return ti;
      }
      const open = this.info.open.has(n.key);
      const ti = new vscode.TreeItem(path.basename(n.key), !count ? None : open ? Expanded : Collapsed);
      ti.description = [count ? String(count) : 'no agent files yet', open ? 'open' : tilde(path.dirname(n.key))].join(' · ');
      ti.tooltip = n.key;
      ti.iconPath = new vscode.ThemeIcon(open ? 'folder-opened' : 'folder');
      ti.contextValue = open ? 'project.open' : 'project';
      ti.id = `project:${n.key}`;
      return ti;
    }
    if (n.t === 'pkind') {
      // Opening a project shows its files right away. The user level can hold hundreds, so it stays folded.
      const ti = new vscode.TreeItem(KIND_LABEL[n.kind], n.key === GLOBAL ? Collapsed : Expanded);
      ti.description = String(this.store.byProjectKind(n.key, n.kind).length);
      ti.iconPath = new vscode.ThemeIcon(KIND_ICON[n.kind]);
      ti.id = `kind:${n.kind}:${n.key}`;
      return ti;
    }
    if (n.t === 'part') {
      const { part } = n;
      const ti = new vscode.TreeItem(part.name, None);
      ti.description = [PART_LABEL[part.kind][0], part.description].filter(Boolean).join(' · ');
      ti.tooltip = [part.description, part.path].filter(Boolean).join('\n\n');
      const off = n.plugin.enabled === 'off';
      ti.iconPath = new vscode.ThemeIcon(PART_ICON[part.kind], off ? DIM : undefined);
      if (off) ti.resourceUri = dimUri(`${n.plugin.id}/${part.kind}/${part.name}`);
      ti.contextValue = 'pluginPart';
      ti.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(part.path)] };
      return ti;
    }
    const i = n.item;
    const plugin = pluginOf(i);
    const ti = new vscode.TreeItem(i.kind === 'instructions' && i.workspaceRoot ? relOf(i) : i.name, plugin?.parts.length ? Collapsed : None);
    const tag = i.tool !== 'shared' ? TOOL_LABEL[i.tool] : '';
    const n2 = i.alsoReadBy.length;
    const also = !n2 ? '' : n2 > 2 ? `read by ${n2}${i.tool === 'shared' ? '' : ' more'} tools` : `also ${i.alsoReadBy.map((t) => TOOL_LABEL[t]).join(', ')}`;
    const gs = i.meta.git as GitStatus | undefined;
    const off = i.enabled === 'off';
    const offText = !off ? '' : i.meta.offIn ? (i.alsoReadBy.length ? 'off in Claude Code' : 'off') : i.meta.off === 'file' ? 'off' : '';
    ti.description = [offText, tag, i.scope === 'local' ? 'only for you' : '', also, gs && gs !== 'outside-git' ? GIT_LABEL[gs] : ''].filter(Boolean).join(' · ');
    if (plugin) ti.description = `${off ? 'off · ' : ''}${i.scope === 'managed' ? 'managed · ' : ''}${pluginNote(plugin)}`;
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${i.name}** — ${i.kind}, ${i.scope}\n\n`);
    if (plugin) md.appendText(`${plugin.id}${plugin.version ? `, version ${plugin.version}` : ''}\n\n`);
    if (i.description) md.appendText(i.description + '\n\n');
    md.appendMarkdown(`\`${i.path}\``);
    if (n2) md.appendMarkdown(`\n\n${i.tool === 'shared' ? 'Read by' : 'Also read by'} ${i.alsoReadBy.map((t) => TOOL_LABEL[t]).join(', ')}`);
    if (gs) md.appendMarkdown(`\n\nGit: ${GIT_LABEL[gs]}`);
    if (i.problems.length) md.appendMarkdown('\n\n⚠ ' + i.problems.map((p) => p.replace(/[<>]/g, '')).join('\n\n⚠ '));
    ti.tooltip = md;
    const canSwitch = switchesFor(i).length > 0;
    if (canSwitch) {
      const state = off ? vscode.TreeItemCheckboxState.Unchecked : vscode.TreeItemCheckboxState.Checked;
      ti.checkboxState = { state, tooltip: off ? 'Off. Tick to turn it on' : 'On. Untick to turn it off' };
    }
    ti.contextValue = `item${canSwitch ? (off ? '.off' : '.on') : ''}${hasStates(i) ? '.states' : ''}${plugin ? `.plugin${plugin.installed ? '.installed' : ''}${plugin.missing ? '.missing' : ''}` : ''}`;
    if (off) ti.resourceUri = dimUri(i.id);
    ti.iconPath = i.problems.length ? new vscode.ThemeIcon('warning') : off ? new vscode.ThemeIcon('circle-slash', DIM) : new vscode.ThemeIcon(plugin ? 'extensions' : 'file');
    // A click on a plugin only unfolds it.
    if (!plugin?.parts.length) ti.command = { command: 'aicockpit.open', title: 'Open', arguments: [n] };
    return ti;
  }

  private projects(): Node[] {
    const { open, added, finding } = this.info;
    const { shown, empty } = this.store.projects(open, added);
    return [
      { t: 'project', key: GLOBAL },
      ...shown.map((key): Node => ({ t: 'project', key })),
      ...(empty.length ? [{ t: 'empty' as const, keys: empty }] : []),
      ...(finding ? [] : [{ t: 'find' as const }]),
    ];
  }

  getChildren(n?: Node): Node[] {
    if (!n) return this.projects();
    if (n.t === 'empty') return n.keys.map((key) => ({ t: 'project', key }));
    if (n.t === 'item') return (pluginOf(n.item)?.parts ?? []).map((part) => ({ t: 'part', part, plugin: n.item }));
    if (n.t === 'project') return KIND_ORDER.filter((k) => this.store.byProjectKind(n.key, k).length).map((kind) => ({ t: 'pkind', key: n.key, kind }));
    if (n.t === 'pkind') return this.store.byProjectKind(n.key, n.kind).sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path)).map((item) => ({ t: 'item', item }));
    return [];
  }
}
export type { Node };
