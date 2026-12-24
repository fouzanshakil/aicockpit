import * as vscode from 'vscode';
import type { AgentItem } from './core/types';
import { TOOL_LABEL } from './core/tools';
import type { LibraryController } from './library/controller';
import { gitStatusOf } from './services/git-status';
import { switchesFor, turnOff, turnOn, type SwitchKind } from './services/switches';

/** Turns an item on or off, asking only when the choice reaches other tools or teammates. */
export async function switchItem(i: AgentItem, on: boolean, library: LibraryController, how?: SwitchKind): Promise<void> {
  if (!vscode.workspace.isTrusted) throw new Error('turning items on or off is disabled in untrusted workspaces.');
  const ways = switchesFor(i);
  if (!ways.length) throw new Error(`"${i.name}" has no on/off switch. Use the Library to add or remove it.`);
  if (i.kind === 'plugin') { await library.plugins.switchItem(i, on); return; }
  const env = library.env();
  if (on) { await library.locked(() => turnOn(i, env)); return; }

  const git = String(i.meta.git ?? await gitStatusOf(i.path));
  const team = git.startsWith('committed') ? ' The file is in git, so teammates get the change too if you commit it.' : '';
  const readers = [i.tool, ...i.alsoReadBy].filter((t) => t !== 'shared' && library.tools().includes(t));
  let way = how ?? ways[0];
  if (!how && ways.length > 1 && readers.some((t) => t !== 'claude-code')) {
    const pick = await vscode.window.showQuickPick([
      { label: 'For Claude Code only', detail: 'Uses your own Claude settings. Other tools and teammates keep it.', w: 'setting' as const },
      { label: 'For every tool', detail: `Adds ".off" to the file name, so no tool finds it.${team}`, w: 'file' as const },
    ], { placeHolder: `Turn off "${i.name}"` });
    if (!pick) return;
    way = pick.w;
  } else if (!how && way === 'file' && (team || readers.length > 1)) {
    const names = readers.map((t) => TOOL_LABEL[t]).join(', ');
    const ok = await vscode.window.showWarningMessage(`Turn off "${i.name}"?`, {
      modal: true,
      detail: `The file gets ".off" at the end of its name, so no tool finds it.${readers.length > 1 ? ` This affects ${names}.` : ''}${team}\n\nTick it again to turn it back on.`,
    }, 'Turn Off');
    if (ok !== 'Turn Off') return;
  }
  await library.locked(() => turnOff(i, way, env));
}
