import * as vscode from 'vscode';
import * as path from 'path';
import type { Tool } from '../core/types';
import { Store, TOOL_LABEL } from '../core/store';
import { alwaysLoadedBytes, annotateContext, COMBINE_NOTE, effectiveContext, relOf, SECTIONS, toolsInUse, type ContextNote, type Section } from '../services/effective-context';
import { DIM, dimUri } from './dimmed';

type CNode =
  | { t: 'tool'; tool: Tool; notes: ContextNote[]; bytes: number }
  | { t: 'section'; tool: Tool; section: Section; notes: ContextNote[] }
  | { t: 'note'; text: string }
  | { t: 'entry'; tool: Tool; note: ContextNote };

const { Expanded, Collapsed, None } = vscode.TreeItemCollapsibleState;
const SECTION_ICON: Record<Section, string> = { start: 'list-ordered', later: 'clock', skill: 'sparkle', agent: 'robot' };

/** Sidebar view: for the folder of the active editor, what each tool uses, when, and what is left out. */
export class ContextTreeProvider implements vscode.TreeDataProvider<CNode> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private roots: CNode[] = [];
  /** True when the store changed, so the next refresh rebuilds even for the same folder. */
  private dirty = true;
  root: string | undefined;

  constructor(private store: Store) {
    store.onDidChange(() => { this.dirty = true; void this.refresh(); });
    vscode.window.onDidChangeActiveTextEditor(() => void this.refresh());
    vscode.workspace.onDidChangeWorkspaceFolders(() => void this.refresh());
  }

  private pickRoot(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const folder = (uri && vscode.workspace.getWorkspaceFolder(uri)) ?? vscode.workspace.workspaceFolders?.[0];
    return folder?.uri.fsPath;
  }

  async refresh() {
    const root = this.pickRoot();
    if (root === this.root && !this.dirty) return;
    this.root = root;
    this.dirty = false;
    const roots: CNode[] = [];
    if (root) {
      for (const tool of toolsInUse(this.store.all(), root)) {
        const entries = effectiveContext(this.store.all(), root, tool);
        roots.push({ t: 'tool', tool, notes: await annotateContext(entries), bytes: alwaysLoadedBytes(entries) });
      }
    }
    this.roots = roots;
    this.emitter.fire();
  }

  getTreeItem(n: CNode): vscode.TreeItem {
    if (n.t === 'tool') {
      const ti = new vscode.TreeItem(TOOL_LABEL[n.tool], n.notes.length ? Expanded : None);
      const used = n.notes.filter((x) => x.entry.state === 'used').length;
      const warn = n.notes.filter((x) => x.warnings.length).length;
      ti.description = n.notes.length
        ? [`${used} used`, n.notes.length > used ? `${n.notes.length - used} not used` : '', `${Math.round(n.bytes / 100) / 10} KB at the start`, warn ? `${warn} warnings` : ''].filter(Boolean).join(' · ')
        : 'nothing found';
      ti.tooltip = this.root ? `What ${TOOL_LABEL[n.tool]} uses in ${this.root}` : undefined;
      ti.iconPath = new vscode.ThemeIcon(n.tool === 'claude-code' ? 'hubot' : 'edit');
      ti.id = n.tool;
      return ti;
    }
    if (n.t === 'section') {
      const ti = new vscode.TreeItem(SECTIONS[n.section].label, n.section === 'agent' ? Collapsed : Expanded);
      ti.description = SECTIONS[n.section].hint;
      ti.iconPath = new vscode.ThemeIcon(SECTION_ICON[n.section]);
      ti.id = `${n.tool}/${n.section}`;
      return ti;
    }
    if (n.t === 'note') {
      const ti = new vscode.TreeItem('', None);
      ti.description = n.text;
      ti.tooltip = n.text;
      ti.iconPath = new vscode.ThemeIcon('info');
      return ti;
    }
    const { entry, warnings } = n.note;
    const i = entry.item;
    const used = entry.state === 'used';
    const name = i.kind === 'instructions' && i.workspaceRoot ? relOf(i) : i.name;
    const ti = new vscode.TreeItem(entry.order ? `${entry.order}. ${name}` : name, None);
    const level = i.workspaceRoot || i.scope === 'plugin' || i.kind === 'plugin' ? '' : 'user · ';
    const says = used ? entry.how : entry.reason;
    ti.description = `${level}${says}${warnings.length ? ` · ⚠ ${warnings.join('; ')}` : ''}`;
    const at = i.workspaceRoot && i.kind !== 'plugin' ? path.relative(i.workspaceRoot, i.path) : i.path;
    ti.tooltip = [at, `${i.sizeBytes} bytes · ${used ? entry.how : `not used. ${entry.detail ?? 'It is turned off.'}`}`, ...warnings.map((w) => `⚠ ${w}`)].join('\n');
    ti.iconPath = used ? new vscode.ThemeIcon(warnings.length ? 'warning' : 'file') : new vscode.ThemeIcon('circle-slash', DIM);
    if (!used) ti.resourceUri = dimUri(`${n.tool}/${i.id}`);
    ti.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(i.path)] };
    return ti;
  }

  getChildren(n?: CNode): CNode[] {
    if (!n) return this.roots;
    if (n.t === 'tool') {
      return (Object.keys(SECTIONS) as Section[]).flatMap((section): CNode[] => {
        const notes = n.notes.filter((x) => x.entry.section === section);
        return notes.length ? [{ t: 'section', tool: n.tool, section, notes }] : [];
      });
    }
    if (n.t === 'section') {
      const note = n.section === 'start' && n.notes.length > 1 ? COMBINE_NOTE[n.tool] : undefined;
      return [...(note ? [{ t: 'note' as const, text: note }] : []), ...n.notes.map((x) => ({ t: 'entry' as const, tool: n.tool, note: x }))];
    }
    return [];
  }
}
