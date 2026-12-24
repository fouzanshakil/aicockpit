import * as vscode from 'vscode';
import * as os from 'os';
import type { AgentItem } from '../core/types';
import { expandHome } from '../services/roots';
import type { LibraryController } from '../library/controller';
import type { Target } from '../library/types';
import { targetLabel } from '../views/library-provider';
import { available, findClaude, installArgs, marketplaceArgs, runner, uninstallArgs, updateArgs, type Run } from './cli';
import { needsInstall, placeNote, pluginOf, PluginSet, setPlugin, type InstallScope, type Plugin } from './plugins';

const RISK = 'Plugins can run code on your computer through hooks and MCP servers. Install only plugins that you trust.';
const inform = (m: string) => void vscode.window.showInformationMessage(`AICockpit: ${m}`);

/** Turning plugins on and off, and installing, updating and removing them through Claude Code. */
export class PluginController {
  set = new PluginSet();
  constructor(private library: LibraryController, private out: vscode.OutputChannel, private rescan: () => Promise<unknown>) {}

  private needTrust() { if (!vscode.workspace.isTrusted) throw new Error('changes are disabled in untrusted workspaces.'); }

  private async claude(): Promise<Run> {
    const chosen = vscode.workspace.getConfiguration('aicockpit').get<string>('claudePath', '').trim();
    const bin = await findClaude(chosen ? expandHome(chosen) : undefined, os.homedir());
    if (!bin) throw new Error(chosen ? `${chosen} was not found. Check the setting aicockpit.claudePath.` : 'the "claude" command was not found. Install Claude Code, or set its path in aicockpit.claudePath.');
    return runner(bin);
  }

  /** Runs one `claude plugin` command. If it fails, offers the same command in a terminal, where Claude Code can ask questions. */
  private async run(title: string, args: string[], cwd = os.homedir()): Promise<boolean> {
    const run = await this.claude();
    try {
      const text = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, () => this.library.locked(() => run(args, cwd)));
      this.out.appendLine(`claude ${args.join(' ')}\n${text.trim()}`);
      return true;
    } catch (e: any) {
      this.out.appendLine(`claude ${args.join(' ')}\nfailed: ${e.message}`);
      const safe = args.every((a) => /^[\w.@:/#~-]+$/.test(a));
      void vscode.window.showErrorMessage(`AICockpit: ${e.message}`, ...(safe ? ['Open in Terminal'] : [])).then((pick) => {
        if (pick !== 'Open in Terminal') return;
        const t = vscode.window.createTerminal({ name: 'Claude plugins', cwd });
        t.show();
        t.sendText(`claude ${args.join(' ')}`, false);
      });
      return false;
    }
  }

  /** Turns plugins on or off in projects or at the user level. A plugin that is new to a place is installed there first: for this user only, unless the project already turns it on for everyone. */
  async apply(changes: { id: string; target: Target; on: boolean }[]): Promise<void> {
    const errors: string[] = [];
    let done = 0;
    try {
      this.needTrust();
      for (const { id, target, on } of changes) {
        const p = this.set.get(id);
        try {
          if (on && p && needsInstall(this.set, p, target.root)) {
            if (await this.run(`Installing ${p.name} for ${targetLabel(target)}`, installArgs(id, !target.root ? 'user' : this.set.state(p, target.root).by === 'project' && this.set.state(p, target.root).on ? 'project' : 'local'), target.root)) done++;
          } else { await this.library.locked(() => setPlugin(this.set, id, on, target.root, this.library.env())); done++; }
        } catch (e: any) { errors.push(e.message); }
        // The next change may depend on this one.
        if (changes.length > 1) await this.rescan();
      }
    } finally { await this.rescan(); }
    if (errors.length) throw new Error(errors.join(' '));
    if (done) vscode.window.setStatusBarMessage('AICockpit: saved. Sessions that are open need /reload-plugins.', 6000);
  }

  switchItem(i: AgentItem, on: boolean): Promise<void> { return this.apply([{ id: pluginOf(i)!.id, target: { root: i.workspaceRoot }, on }]); }

  private async pick(id: string | undefined): Promise<Plugin | undefined> {
    if (id) return this.set.get(id);
    if (!this.set.plugins.length) { inform('no Claude plugins are installed.'); return undefined; }
    return (await vscode.window.showQuickPick(this.set.plugins.map((p) => ({ label: p.name, description: p.from, detail: p.description, p })), { placeHolder: 'Which plugin?', matchOnDetail: true }))?.p;
  }

  async choosePlaces(id?: string): Promise<void> {
    const p = await this.pick(id);
    if (!p) return;
    const rows = this.library.targets().filter((t) => this.set.fits(p, t.root)).map((target) => {
      const s = this.set.state(p, target.root);
      return { label: targetLabel(target), description: target.root, detail: placeNote(this.set, p, target.root) || undefined, picked: s.on && !!s.install, target };
    });
    const chosen = await vscode.window.showQuickPick(rows, { canPickMany: true, placeHolder: `Turn on "${p.name}" in` });
    if (chosen) await this.apply(rows.filter((r) => r.picked !== chosen.includes(r)).map((r) => ({ id: p.id, target: r.target, on: !r.picked })));
  }

  async install(target?: Target): Promise<void> {
    this.needTrust();
    const run = await this.claude();
    const list = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading your Claude plugin marketplaces' }, () => available(run, target?.root ?? os.homedir()));
    const add = { label: '$(add) Add a Marketplace...', description: 'a GitHub repo, git URL or folder with plugins', alwaysShow: true, a: undefined };
    const pick = await vscode.window.showQuickPick([add, ...list.map((a) => ({ label: a.name, description: `${a.from}${a.installs ? ` · ${a.installs.toLocaleString()} installs` : ''}`, detail: a.description, alwaysShow: false, a }))], { placeHolder: 'Which plugin do you want to install?', matchOnDescription: true, matchOnDetail: true });
    if (!pick) return;
    if (!pick.a) { if (await this.addMarketplace()) await this.install(target); return; }
    const { a } = pick;
    const at = target ?? (await vscode.window.showQuickPick(this.library.targets().map((t) => ({ label: targetLabel(t), description: t.root, t })), { placeHolder: `Install "${a.name}" for` }))?.t;
    if (!at) return;
    let scope: InstallScope = 'user';
    if (at.root) {
      const s = await vscode.window.showQuickPick([
        { label: 'Only for me', detail: 'Saved in .claude/settings.local.json.', s: 'local' as const },
        { label: 'For everyone in this project', detail: 'Saved in .claude/settings.json. Teammates who get that file also have to install the plugin once.', s: 'project' as const },
      ], { placeHolder: `Who should use "${a.name}" in ${targetLabel(at)}?` });
      if (!s) return;
      scope = s.s;
    }
    const ok = await vscode.window.showWarningMessage(`Install "${a.name}" for ${targetLabel(at)}?`, { modal: true, detail: [a.description, `From the marketplace ${a.from}.`, RISK].filter(Boolean).join('\n\n') }, 'Install');
    if (ok !== 'Install') return;
    if (await this.run(`Installing ${a.name}`, installArgs(a.id, scope), at.root)) inform(`${a.name} is installed for ${targetLabel(at)}. Sessions that are open need /reload-plugins.`);
    await this.rescan();
  }

  async addMarketplace(): Promise<boolean> {
    this.needTrust();
    const source = await vscode.window.showInputBox({ title: 'Add a Claude plugin marketplace', prompt: 'GitHub owner/repo, a git URL, or a full folder path', placeHolder: 'anthropics/claude-plugins-official' });
    if (!source) return false;
    const s = source.trim();
    return this.run(`Adding ${s}`, marketplaceArgs(/^~[/\\]/.test(s) ? expandHome(s) : s));
  }

  async update(i: AgentItem): Promise<void> {
    this.needTrust();
    const m = pluginOf(i);
    if (!m?.installed) return;
    const before = m.version;
    if (await this.run(`Updating ${i.name}`, updateArgs(m.id, m.installed), i.workspaceRoot)) {
      await this.rescan();
      const now = this.set.get(m.id);
      const after = now && this.set.installFor(now, i.workspaceRoot)?.version;
      inform(after && after !== before ? `${i.name} was updated to ${after}. Sessions that are open need /reload-plugins.` : `${i.name} is already at the latest version.`);
    }
  }

  async uninstall(i: AgentItem): Promise<void> {
    this.needTrust();
    const m = pluginOf(i);
    if (!m?.installed || m.installed === 'managed') return;
    const last = (this.set.get(m.id)?.installs.length ?? 0) < 2;
    const where = targetLabel({ root: i.workspaceRoot });
    const ok = await vscode.window.showWarningMessage(`Uninstall "${i.name}" from ${where}?`, {
      modal: true,
      detail: [m.installed === 'project' ? 'This also takes it out of .claude/settings.json, so teammates lose it if you commit that file.' : '', last ? 'Claude Code also deletes the options, keys and data that it saved for this plugin.' : 'It stays installed in the other places that use it.', 'To keep it but not use it, turn it off instead.'].filter(Boolean).join('\n\n'),
    }, 'Uninstall');
    if (ok !== 'Uninstall') return;
    await this.run(`Uninstalling ${i.name}`, uninstallArgs(m.id, m.installed), i.workspaceRoot);
    await this.rescan();
  }
}
