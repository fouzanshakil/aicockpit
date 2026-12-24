import * as path from 'path';
import { isInside } from '../services/roots';
import type { AgentItem, Kind } from './types';

type Listener = () => void;

/** In-memory store; views subscribe and never read disk. */
export class Store {
  private items: AgentItem[] = [];
  private listedItems: AgentItem[] = [];
  private byKey = new Map<string, AgentItem[]>();
  private listeners = new Set<Listener>();
  /** Every project that is shown, also the ones without agent files. */
  roots: string[] = [];
  set(items: AgentItem[], roots: string[] = this.roots) {
    this.items = items;
    this.roots = roots;
    this.listedItems = items.filter((i) => !ownedByInnerProject(i, roots));
    this.byKey = new Map();
    for (const i of this.listedItems) {
      const key = projectKey(i);
      const list = this.byKey.get(key);
      if (list) list.push(i); else this.byKey.set(key, [i]);
    }
    this.listeners.forEach((l) => l());
  }
  /** All items as each project sees them, so a file can be in here twice when one project is inside another. */
  all() { return this.items; }
  /** Every item once, under the project it belongs to. */
  listed() { return this.listedItems; }
  onDidChange(l: Listener) { this.listeners.add(l); return { dispose: () => this.listeners.delete(l) }; }
  byProject(key: string) { return this.byKey.get(key) ?? []; }
  /** Open projects first, then the others by name. Found projects without agent files are kept apart. */
  projects(open: Set<string>, added: Set<string>): { shown: string[]; empty: string[] } {
    const all = [...this.roots].sort((a, b) => Number(open.has(b)) - Number(open.has(a)) || path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
    const show = (r: string) => open.has(r) || added.has(r) || this.byProject(r).length > 0;
    return { shown: all.filter(show), empty: all.filter((r) => !show(r)) };
  }
  byProjectKind(key: string, kind: Kind) { return this.byProject(key).filter((i) => i.kind === kind); }
}

/** True for a file in a subfolder that is a listed project itself, which shows the file. */
function ownedByInnerProject(i: AgentItem, roots: string[]): boolean {
  const outer = i.workspaceRoot;
  return i.scope === 'nested' && !!outer && roots.some((r) => r.length > outer.length && r.startsWith(outer) && isInside(r, outer) && isInside(i.path, r));
}

export const KIND_ORDER: Kind[] = ['instructions', 'rule', 'skill', 'agent', 'command', 'mcp-server', 'hook', 'settings', 'plugin', 'output-style'];
export const KIND_LABEL: Record<Kind, string> = {
  instructions: 'Instructions', rule: 'Rules', skill: 'Skills', agent: 'Agents', command: 'Commands',
  'mcp-server': 'MCP Servers', hook: 'Hooks', settings: 'Settings', plugin: 'Plugins', 'output-style': 'Output Styles',
};
export { TOOL_LABEL } from './tools';

export const GLOBAL = '';
export function projectKey(i: AgentItem): string { return i.workspaceRoot ?? GLOBAL; }
