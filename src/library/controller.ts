import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exists, listDir, statSafe } from '../core/fsutil';
import { claudeJson, REAL_TOOLS, TOOL_DIRS, TOOL_HOMES, TOOL_LABEL } from '../core/tools';
import type { Tool } from '../core/types';
import { expandHome } from '../services/roots';
import { defaultContext } from '../services/scanner';
import { PluginController } from '../plugins/controller';
import { LibraryTreeProvider, targetLabel, type LibNode } from '../views/library-provider';
import type { Node } from '../views/tree-provider';
import { clearIgnored, collect, copiesOf, CREATABLE, createInLibrary, deleteFromLibrary, importLibrary, initLibrary, install, instructionSpots, isLibrary, listLibrary, MARKER, promote, readMcpEntry, scanTarget, supports, uninstall } from './library';
import { mcpSpots, references, renderMcp, sanitizeMcp, secretsIn, type Secrets } from './mcp';
import { SecretBox } from './secret-box';
import { LIBRARY_LABEL, type LibraryEntry, type LibraryEnv, type Target } from './types';

const cfg = () => vscode.workspace.getConfiguration('aicockpit');
const info = (m: string, ...a: string[]) => vscode.window.showInformationMessage(`AICockpit: ${m}`, ...a);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Connects the library to the editor: settings, secret storage, the Library view and its commands. */
export class LibraryController {
  readonly tree = new LibraryTreeProvider();
  readonly plugins: PluginController;
  private secrets: SecretBox;
  private roots: string[] = [];
  private detected: Tool[] = ['claude-code'];
  private queue: Promise<unknown> = Promise.resolve();
  private watchers: vscode.Disposable[] = [];
  private watchKey = '';
  private logged = new Set<string>();
  private askedFor = new Set<string>();

  constructor(private context: vscode.ExtensionContext, private out: vscode.OutputChannel, private rescan: () => Promise<unknown>, private changed: () => void) {
    this.plugins = new PluginController(this, out, rescan);
    this.secrets = new SecretBox(context.secrets);
    const view = vscode.window.createTreeView('aicockpit.library', { treeDataProvider: this.tree, showCollapseAll: true, manageCheckboxStateManually: true });
    const reg = (id: string, f: (n: any) => unknown) => vscode.commands.registerCommand(`aicockpit.library.${id}`, (n) => this.guard(() => f(n)));
    context.subscriptions.push(
      view, { dispose: () => this.watchers.forEach((w) => w.dispose()) },
      view.onDidChangeCheckboxState((e) => this.guard(async () => {
        for (const [n, state] of e.items) {
          if (n.t === 'use') await this.apply([{ entry: n.entry, target: n.target, on: state === vscode.TreeItemCheckboxState.Checked }]);
          if (n.t === 'pluginUse') await this.plugins.apply([{ id: n.plugin.id, target: n.target, on: state === vscode.TreeItemCheckboxState.Checked }]);
        }
      })),
      reg('chooseFolder', () => this.chooseFolder()),
      reg('openFolder', () => { const l = this.folder(); if (l) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(l)); }),
      reg('collect', () => this.collectNow()),
      reg('byItem', () => this.tree.setMode('item')),
      reg('byProject', () => this.tree.setMode('project')),
      reg('new', () => this.create()),
      reg('open', async (n?: LibNode) => { const e = await this.entryOf(n); if (e) await this.openFile(e.file); }),
      reg('useIn', async (n?: LibNode) => { const e = await this.entryOf(n); if (e) await this.pickTargets(e); }),
      reg('chooseItems', async (n?: LibNode | Node) => { const t = await this.targetOf(n); if (t) await this.pickItems(t); }),
      reg('delete', async (n?: LibNode) => { const e = await this.entryOf(n); if (e) await this.remove(e); }),
      reg('update', async (n?: LibNode) => { if (n?.t === 'use') await this.apply([{ entry: n.entry, target: n.target, on: true }], true); }),
      reg('promote', async (n?: LibNode) => { if (n?.t === 'use') await this.promote(n.entry, n.target); }),
      vscode.commands.registerCommand('aicockpit.addProject', () => this.guard(() => this.addProject())),
      vscode.commands.registerCommand('aicockpit.removeProject', (n) => this.guard(() => this.removeProject(n))),
      vscode.commands.registerCommand('aicockpit.chooseTools', () => this.guard(() => this.chooseTools())),
      vscode.commands.registerCommand('aicockpit.userSetup', () => this.guard(() => this.userSetup())),
    );
  }

  /** The library folder, or undefined until the user chooses one. */
  folder(): string | undefined {
    const p = cfg().get<string>('library.folder', '');
    return typeof p === 'string' && p.trim() ? expandHome(p) : undefined;
  }

  env(): LibraryEnv {
    const { home, claudeDir } = defaultContext();
    return { home, claudeDir, backupDir: path.join(this.context.globalStorageUri.fsPath, 'backups'), tools: this.tools() };
  }

  /** The tools the user works with: their own choice, or the ones with a folder in the home folder. */
  tools(): Tool[] {
    const chosen = (cfg().get<string[]>('tools', []) ?? []).filter((t): t is Tool => REAL_TOOLS.includes(t as Tool));
    return chosen.length ? chosen : this.detected;
  }
  private async detectTools(): Promise<void> {
    const ctx = defaultContext();
    const found: Tool[] = ['claude-code'];
    for (const [tool, dirs] of Object.entries(TOOL_HOMES)) {
      if ((await Promise.all(dirs.map((d) => exists(d(ctx))))).some(Boolean)) found.push(tool as Tool);
    }
    this.detected = found;
  }

  private async chooseTools(): Promise<void> {
    await this.detectTools();
    const now = this.tools();
    const chosen = await vscode.window.showQuickPick(REAL_TOOLS.map((t) => ({ label: TOOL_LABEL[t], description: this.detected.includes(t) ? 'found on this computer' : '', picked: now.includes(t), t })), {
      canPickMany: true, placeHolder: 'Which AI coding tools do you use? Library items are added where these tools look.',
    });
    if (!chosen?.length) return;
    await cfg().update('tools', chosen.map((x) => x.t), vscode.ConfigurationTarget.Global);
    await this.rescan();
  }

  targets(): Target[] {
    const { claudeDir } = this.env();
    // A window opened on the home folder is the user level itself, not one more project.
    const roots = this.roots.filter((r) => path.join(r, '.claude') !== claudeDir);
    const names = roots.map((r) => path.basename(r));
    // Two projects called "web" get their parent folder's name as well.
    const label = (r: string) => (names.filter((n) => n === path.basename(r)).length > 1 ? `${path.basename(path.dirname(r))}-${path.basename(r)}` : path.basename(r));
    return [{}, ...roots.map((root) => ({ root, label: label(root) }))];
  }

  /** One library operation at a time, so a collect never reads a half-made change. */
  locked<T>(f: () => Promise<T>): Promise<T> {
    const next = this.queue.then(f, f);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async guard(f: () => unknown): Promise<void> {
    try { await f(); } catch (e: any) { void vscode.window.showErrorMessage(`AICockpit: ${e?.message ?? e}`); }
  }

  private keepSecrets = (server: string, s: Secrets, root: string | undefined) => this.secrets.keep(server, s, root);

  /** Saves the keys that a place uses now, before its config is changed, so its own keys come back later and not another project's. */
  private async rescueSecrets(e: LibraryEntry, t: Target, env: LibraryEnv): Promise<void> {
    const found = await secretsIn(e.name, t, env);
    if (Object.keys(found).length) await this.keepSecrets(e.name, found, t.root);
  }

  useRoots(roots: string[]): void { this.roots = roots; }

  /** Called after every scan. Collects new items when allowed, then redraws. `empty` are the projects where the scan found nothing, so they are not read again. */
  async refresh(roots: string[], empty: Set<string>): Promise<void> {
    this.roots = roots;
    const lib = this.folder();
    await vscode.commands.executeCommand('setContext', 'aicockpit.hasLibrary', !!lib);
    if (!lib) { this.tree.set(undefined); await this.watch(undefined); return; }
    await this.detectTools();
    await this.guard(() => this.locked(async () => {
      const env = this.env();
      const scans = await Promise.all(this.targets().map(async (target) => ({ target, installed: target.root && empty.has(target.root) ? [] : await scanTarget(target, env) })));
      if (vscode.workspace.isTrusted && cfg().get('library.autoCollect', true)) {
        const r = await collect(scans, lib, env, this.keepSecrets);
        for (const i of r.added) this.out.appendLine(`Library: added ${i.kind} ${i.name} from ${i.path}`);
        for (const s of r.skipped) {
          const line = `Library: did not add ${s.item.kind} ${s.item.name} from ${s.item.path}: ${s.reason}`;
          if (!this.logged.has(line)) { this.logged.add(line); this.out.appendLine(line); }
        }
      }
      this.tree.set({ entries: await listLibrary(lib), targets: scans, plugins: this.plugins.set });
      await this.watch(lib);
    }));
  }

  /** Watches the library, the user-level folders and projects outside the window, so items added there are picked up. */
  private async watch(lib: string | undefined): Promise<void> {
    const env = this.env();
    const open = new Set((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath));
    const outside = lib ? this.roots.filter((r) => !open.has(r)).slice(0, 50) : [];
    // Watching a project's whole tree would be slow, so watch its top folder and the tool folders it has.
    const dirs = (await Promise.all(outside.flatMap((r) => [...TOOL_DIRS, '.github', '.vscode'].map((d) => path.join(r, d)))
      .map(async (d) => ((await statSafe(d))?.isDirectory() ? [d] : [])))).flat();
    const key = JSON.stringify([lib, outside, dirs]);
    if (key === this.watchKey) return;
    this.watchKey = key;
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    if (!lib) return;
    const add = (dir: string, glob: string) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), glob));
      w.onDidCreate(this.changed); w.onDidChange(this.changed); w.onDidDelete(this.changed);
      this.watchers.push(w);
    };
    add(lib, '**/*');
    add(env.claudeDir, '{settings.json,CLAUDE.md}');
    for (const d of ['skills', 'agents', 'commands', 'rules', 'output-styles']) add(path.join(env.claudeDir, d), '**/*');
    add(path.join(env.home, '.agents', 'skills'), '**/*');
    for (const r of outside) add(r, '{*.md,.*,opencode.json}');
    for (const d of dirs) add(d, '**/*');
  }

  private needTrust() { if (!vscode.workspace.isTrusted) throw new Error('changes are disabled in untrusted workspaces.'); }
  private async needFolder(): Promise<string | undefined> {
    if (!this.folder()) await this.chooseFolder();
    return this.folder();
  }

  private async chooseFolder(): Promise<void> {
    this.needTrust();
    const old = this.folder();
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, defaultUri: vscode.Uri.file(old ?? os.homedir()),
      openLabel: 'Keep the Library Here', title: 'Choose a folder for your AICockpit library',
    });
    if (!picked?.length) return;
    let dir = picked[0].fsPath;
    const { claudeDir } = this.env();
    if (/^\.(claude|cursor|agents)$/.test(path.basename(dir)) || dir === claudeDir) throw new Error('the library has to be separate from .claude and .cursor folders. Choose another folder.');
    // A folder that already holds other things gets its own subfolder, so nothing is mixed up.
    if (!(await isLibrary(dir)) && (await listDir(dir)).some((e) => !e.name.startsWith('.'))) dir = path.join(dir, 'aicockpit-library');
    if (dir === old) return;
    const ok = await vscode.window.showInformationMessage(`Use ${dir} as your library?`, {
      modal: true,
      detail: 'Instruction files such as CLAUDE.md and AGENTS.md, skills, MCP servers, agents, commands, rules, hooks and output styles found in your projects and your user-level setup are copied here, and new ones are added as they appear. Your projects are not changed until you tick or untick something.\n\n'
        + 'Keys in MCP configs are not written to the library. They are kept in this editor\'s secret storage.',
    }, 'Use This Folder');
    if (ok !== 'Use This Folder') return;
    await initLibrary(dir);
    if (old && (await exists(path.join(old, MARKER)))) {
      const copy = await info(`copy your current library to ${dir} too? The old folder is left as it is.`, 'Copy', 'Start Fresh');
      if (copy === 'Copy') await this.locked(() => importLibrary(old, dir));
    }
    await cfg().update('library.folder', dir, vscode.ConfigurationTarget.Global);
    await this.rescan();
    const n = this.tree.state?.entries.length ?? 0;
    void info(`your library is ready with ${plural(n, 'item')}.`);
  }

  private async collectNow(): Promise<void> {
    this.needTrust();
    const lib = await this.needFolder();
    if (!lib) return;
    const before = this.tree.state?.entries.length ?? 0;
    const pick = await vscode.window.showQuickPick([
      { label: 'Collect new items', all: false },
      { label: 'Collect everything', description: 'Also brings back items you deleted from the library', all: true },
    ], { placeHolder: 'Copy items from your projects into the library' });
    if (!pick) return;
    if (pick.all) await this.locked(() => clearIgnored(lib));
    const env = this.env();
    const r = await this.locked(async () => collect(await Promise.all(this.targets().map(async (target) => ({ target, installed: await scanTarget(target, env) }))), lib, env, this.keepSecrets));
    await this.rescan();
    const added = Math.max(r.added.length, (this.tree.state?.entries.length ?? 0) - before);
    const more = r.skipped.length ? ` ${plural(r.skipped.length, 'item')} could not be added.` : '';
    if ((await info(`${plural(added, 'new item')} added to the library.${more}`, ...(more ? ['Show Why'] : []))) === 'Show Why') {
      for (const s of r.skipped) this.out.appendLine(`Not added: ${s.item.kind} ${s.item.name} (${s.item.path}): ${s.reason}`);
      this.out.show();
    }
  }

  private async create(): Promise<void> {
    this.needTrust();
    const lib = await this.needFolder();
    if (!lib) return;
    const kind = await vscode.window.showQuickPick(CREATABLE.map((k) => ({ label: LIBRARY_LABEL[k], k })), { placeHolder: 'What do you want to add to the library?' });
    if (!kind) return;
    const name = await vscode.window.showInputBox({ prompt: 'Name (lowercase, digits, hyphens)', validateInput: (v) => (/^[a-z0-9][a-z0-9-]{0,63}$/.test(v) ? undefined : 'Use lowercase letters, digits and hyphens') });
    if (!name) return;
    await this.openFile(await this.locked(() => createInLibrary(kind.k, name, lib)));
    await this.rescan();
  }

  private openFile = async (f: string) => { await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(f)); };

  private async entryOf(n?: LibNode): Promise<LibraryEntry | undefined> {
    if (n?.t === 'entry' || n?.t === 'use') return n.entry;
    if (!(await this.needFolder())) return undefined;
    const list = this.tree.state?.entries ?? [];
    if (!list.length) { void info('the library is empty.'); return undefined; }
    return (await vscode.window.showQuickPick(list.map((e) => ({ label: e.name, description: LIBRARY_LABEL[e.kind], detail: e.description, e })), { placeHolder: 'Which library item?', matchOnDetail: true }))?.e;
  }
  private async targetOf(n?: LibNode | Node): Promise<Target | undefined> {
    if (n?.t === 'target' || n?.t === 'use') return n.target;
    if (!(await this.needFolder())) return undefined;
    if (n?.t === 'project') return this.targets().find((t) => (t.root ?? '') === n.key);
    return (await vscode.window.showQuickPick(this.targets().map((t) => ({ label: targetLabel(t), description: t.root, t })), { placeHolder: 'Choose items for which project?' }))?.t;
  }

  private async pickTargets(entry: LibraryEntry): Promise<void> {
    const rows = this.targets().filter((t) => supports(entry.kind, t)).map((target) => {
      const picked = this.tree.stateIn(entry, target) !== 'absent';
      return { label: targetLabel(target), description: target.root, picked, target };
    });
    const chosen = await vscode.window.showQuickPick(rows, { canPickMany: true, placeHolder: `Use "${entry.name}" in` });
    if (chosen) await this.apply(rows.filter((r) => r.picked !== chosen.includes(r)).map((r) => ({ entry, target: r.target, on: !r.picked })));
  }

  private async pickItems(target: Target): Promise<void> {
    const rows = (this.tree.state?.entries ?? []).filter((e) => supports(e.kind, target)).map((entry) => {
      const picked = this.tree.stateIn(entry, target) !== 'absent';
      return { label: entry.name, description: LIBRARY_LABEL[entry.kind], detail: entry.description, picked, entry };
    });
    const chosen = await vscode.window.showQuickPick(rows, { canPickMany: true, matchOnDescription: true, placeHolder: `Library items to use in ${targetLabel(target)}` });
    if (chosen) await this.apply(rows.filter((r) => r.picked !== chosen.includes(r)).map((r) => ({ entry: r.entry, target, on: !r.picked })));
  }

  /** Adds and removes items, then says what happened. `replace` updates copies that are already there. */
  async apply(changes: { entry: LibraryEntry; target: Target; on: boolean }[], replace = false): Promise<void> {
    const errors: string[] = [], kept: string[] = [], needs = new Set<string>();
    let added = 0, removed = 0;
    try {
      this.needTrust();
      const env = this.env();
      const drops = changes.filter((c) => !c.on);
      // A copy that is not in the library in this form would only survive in the backups, so check first.
      const differing = drops.filter((c) => this.tree.stateIn(c.entry, c.target) === 'differs');
      if (differing.length) {
        const ok = await vscode.window.showWarningMessage(`Remove ${plural(differing.length, 'copy').replace('copys', 'copies')} that differ from the library?`, {
          modal: true, detail: differing.map((c) => `${c.entry.name} in ${targetLabel(c.target)}`).join('\n') + '\n\nTo keep a version, cancel, right-click it in the Library view and choose "Save This Version to the Library".',
        }, 'Remove');
        if (ok !== 'Remove') changes = changes.filter((c) => !differing.includes(c));
      }
      const files = drops.filter((c) => c.entry.kind === 'instructions' && changes.includes(c) && !differing.includes(c));
      if (files.length) {
        const list = files.flatMap((c) => copiesOf(c.entry, this.tree.installedIn(c.target)).map((i) => i.path));
        const ok = await vscode.window.showWarningMessage(`Remove ${plural(list.length, 'instruction file')}?`, { modal: true, detail: `${list.join('\n')}\n\nThe library keeps its copy.` }, 'Remove');
        if (ok !== 'Remove') changes = changes.filter((c) => !files.includes(c));
      }
      for (const c of changes) {
        try {
          if (!c.on) {
            if (c.entry.kind === 'mcp-server') await this.rescueSecrets(c.entry, c.target, env);
            await this.locked(() => uninstall(c.entry, c.target, env));
            removed++;
            continue;
          }
          let opts = {};
          if (c.entry.kind === 'instructions' && !replace) {
            const places = await this.instructionFiles(c.entry, c.target);
            if (!places) continue;
            opts = { places };
          }
          if (c.entry.kind === 'mcp-server') {
            await this.rescueSecrets(c.entry, c.target, env);
            const o = await this.mcpOptions(c.entry, c.target, replace);
            if (!o) continue;
            opts = o;
          }
          const r = await this.locked(() => install(c.entry, c.target, env, opts));
          r.needs.filter((x) => process.env[x] === undefined).forEach((x) => needs.add(x));
          kept.push(...r.kept);
          added++;
        } catch (e: any) { errors.push(`${c.entry.name}: ${e.message}`); }
      }
    } finally { await this.rescan(); } // also puts a refused checkbox back
    if (errors.length) void vscode.window.showErrorMessage(`AICockpit: ${errors.join(' ')}`);
    if (needs.size) void vscode.window.showWarningMessage(`AICockpit: set ${[...needs].join(', ')} in your environment for this MCP server to work. The config refers to ${needs.size === 1 ? 'it' : 'them'} by name, so no key is written to the project.`);
    if (kept.length) void vscode.window.showWarningMessage(`AICockpit: ${kept.join(', ')} already existed in the hooks folder with other content and was kept.`);
    if (added || removed) vscode.window.setStatusBarMessage(`AICockpit: ${[added && `${added} ${replace ? 'updated' : 'added'}`, removed && `${removed} removed`].filter(Boolean).join(', ')}`, 4000);
  }

  /** Asks which files get these instructions (CLAUDE.md, AGENTS.md...), and confirms before replacing other text. */
  private async instructionFiles(e: LibraryEntry, t: Target): Promise<string[] | undefined> {
    const env = this.env();
    const spots = instructionSpots(t, env).filter((s) => !s.spec.legacy && (s.spec.tool === 'shared' || env.tools.includes(s.spec.tool)));
    const own = spots.filter((s) => e.name === s.spec.tag || e.name.endsWith(`.${s.spec.tag}`)).sort((a, b) => b.spec.tag.length - a.spec.tag.length)[0] ?? spots[0];
    const here = this.tree.installedIn(t).filter((i) => i.kind === 'instructions');
    const rows = spots.map((s) => {
      const readers = [s.spec.tool, ...(s.spec.alsoReadBy ?? [])].filter((x) => env.tools.includes(x)).map((x) => TOOL_LABEL[x]);
      return { label: s.label, description: here.some((i) => i.path === s.path) ? 'exists, will be replaced' : '', detail: readers.length ? `Read by ${readers.join(', ')}` : undefined, picked: s === own, s };
    });
    const chosen = await vscode.window.showQuickPick(rows, { canPickMany: true, placeHolder: `Write "${e.name}" to which files in ${targetLabel(t)}?` });
    if (!chosen?.length) return undefined;
    const replaced = chosen.filter((c) => here.some((i) => i.path === c.s.path && i.hash !== e.hash));
    if (replaced.length) {
      const ok = await vscode.window.showWarningMessage(`Replace ${replaced.map((c) => c.label).join(', ')} in ${targetLabel(t)}?`, { modal: true, detail: 'The current text is backed up first.' }, 'Replace');
      if (ok !== 'Replace') return undefined;
    }
    return chosen.map((c) => c.s.spec.tag);
  }

  /** Asks where an MCP server should go and for any key that is needed there and not known yet. */
  private async mcpOptions(e: LibraryEntry, t: Target, replace: boolean): Promise<{ places: string[]; values: Secrets } | undefined> {
    const { config, secrets } = sanitizeMcp(e.name, await readMcpEntry(e));
    const refs = references(config);
    const values: Secrets = { ...await this.secrets.get(e.name, t.root), ...secrets };
    const spots = mcpSpots(t, this.env());
    const copies = copiesOf(e, this.tree.installedIn(t)).map((c) => c.place!);
    let places = copies;
    if (!replace) {
      const tools = this.tools();
      const used = await Promise.all(spots.map((s) => exists(s.file)));
      const rows = spots.map((s, i) => ({ s, used: used[i] }))
        .filter(({ s, used: u }) => tools.includes(s.tool) && (!s.label.includes('older') || u))
        .map(({ s, used: u }) => {
          const keys = refs.join(', ');
          const cannot = !s.private && renderMcp(config, s.style).unsupported.length > 0;
          const claude = s.id === 'claude-private' || s.id === 'claude-shared';
          const detail = cannot ? `Not possible in a project: ${TOOL_LABEL[s.tool]} cannot read ${keys} from the environment. Add it under "All projects".`
            : s.private ? `Only for you, never committed.${refs.length ? ' Uses your saved keys.' : ''}`
              : `Shared with the project.${refs.length ? ` Everyone sets ${keys} in their environment.` : ''}`;
          return { label: TOOL_LABEL[s.tool], description: s.label, detail, place: s.id, picked: claude ? !t.root || (s.id === 'claude-private') === refs.length > 0 : !cannot && u && !!t.root };
        });
      if (!rows.length) throw new Error('none of your tools can use an MCP server here. Run "Choose Your AI Tools".');
      const chosen = await vscode.window.showQuickPick(rows, { canPickMany: true, placeHolder: `Add MCP server "${e.name}" to ${targetLabel(t)} for` });
      if (!chosen?.length) return undefined;
      places = chosen.map((c) => c.place);
    }
    const mine = spots.filter((s) => s.private && places.includes(s.id));
    if (mine.length) {
      // Some tools cannot read the environment, so a variable that is set there still has to be written out.
      const mustHave = new Set(mine.flatMap((s) => renderMcp(config, s.style).unsupported));
      const entered: Secrets = {};
      for (const r of refs) {
        const key = `${t.root ?? ''}:${e.name}:${r}`;
        if (values[r] !== undefined || (!mustHave.has(r) && (process.env[r] !== undefined || this.askedFor.has(key)))) continue;
        const v = await vscode.window.showInputBox({ password: true, ignoreFocusOut: true, title: `${e.name} needs ${r}`, prompt: 'Saved in this editor\'s secret storage and written only to your private config. ' + (mustHave.has(r) ? '' : 'Leave empty to use an environment variable instead.') });
        if (v) entered[r] = v; else this.askedFor.add(key);
      }
      if (Object.keys(entered).length) { await this.keepSecrets(e.name, entered, t.root); Object.assign(values, entered); }
    }
    return { places, values };
  }

  private async promote(entry: LibraryEntry, target: Target): Promise<void> {
    this.needTrust();
    const lib = this.folder();
    const env = this.env();
    const copies = copiesOf(entry, await scanTarget(target, env)).filter((c) => c.hash !== entry.hash);
    if (!lib || !copies.length) return;
    const copy = copies.length === 1 ? copies[0] : (await vscode.window.showQuickPick(copies.map((c) => ({ label: c.path, c })), { placeHolder: 'Which copy?' }))?.c;
    if (!copy) return;
    const ok = await vscode.window.showWarningMessage(`Replace "${entry.name}" in the library with the version from ${targetLabel(target)}?`, { modal: true, detail: 'Other projects keep their copies until you update them. The replaced version is backed up.' }, 'Replace');
    if (ok !== 'Replace') return;
    await this.locked(() => promote(entry, copy, target, lib, env, this.keepSecrets));
    await this.rescan();
  }

  private async remove(entry: LibraryEntry): Promise<void> {
    this.needTrust();
    const lib = this.folder();
    if (!lib) return;
    const ok = await vscode.window.showWarningMessage(`Delete "${entry.name}" from the library?`, { modal: true, detail: 'Projects that use it keep their copies. It will not be collected again unless you run Collect and choose everything.' }, 'Delete');
    if (ok !== 'Delete') return;
    await this.locked(() => deleteFromLibrary(entry, lib, this.env()));
    if (entry.kind === 'mcp-server') await this.secrets.forget(entry.name);
    await this.rescan();
  }

  private async addProject(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, openLabel: 'Add Projects', title: 'Add projects or repos to AICockpit' });
    if (!picked?.length) return;
    const cur = projectSetting();
    const add = picked.map((u) => u.fsPath).filter((p) => !cur.map((c) => expandHome(c)).includes(p));
    if (add.length) await cfg().update('projects', [...cur, ...add], vscode.ConfigurationTarget.Global);
    const back = picked.map((u) => u.fsPath);
    if (hiddenProjects().some((p) => back.includes(p))) await cfg().update('hiddenProjects', hiddenProjects().filter((p) => !back.includes(p)), vscode.ConfigurationTarget.Global);
    await this.rescan();
  }

  /** Takes projects out of the list. A project that was found automatically is remembered, so it does not come back. */
  private async removeProject(n?: LibNode | Node): Promise<void> {
    const open = new Set((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath));
    const root = n?.t === 'target' ? n.target.root : n?.t === 'project' ? n.key : undefined;
    let drop = root ? [root] : [];
    if (root && open.has(root)) { void info('this project is open in this window, so it stays in the list.'); return; }
    if (!root) {
      const rows = this.roots.filter((r) => !open.has(r)).map((r) => ({ label: path.basename(r), description: r }));
      if (!rows.length) { void info('there are no projects to remove.'); return; }
      drop = (await vscode.window.showQuickPick(rows, { canPickMany: true, matchOnDescription: true, placeHolder: 'Take these projects out of the list (their files are not touched)' }))?.map((r) => r.description) ?? [];
    }
    if (!drop.length) return;
    const cur = projectSetting();
    const left = cur.filter((c) => !drop.includes(expandHome(c)));
    if (left.length < cur.length) await cfg().update('projects', left, vscode.ConfigurationTarget.Global);
    if ((cfg().get<string[]>('extraRoots', []) ?? []).length) await cfg().update('hiddenProjects', [...new Set([...hiddenProjects(), ...drop])], vscode.ConfigurationTarget.Global);
    await this.rescan();
    void info(`${drop.length === 1 ? path.basename(drop[0]) : plural(drop.length, 'project')} removed from the list. Use Add Projects to bring ${drop.length === 1 ? 'it' : 'them'} back.`);
  }

  /** Claude's user-level files, which apply to every project. */
  private async userSetup(): Promise<void> {
    const env = this.env();
    const f = (n: string) => path.join(env.claudeDir, n);
    const rows: { label: string; description: string; detail: string; file?: string; text?: string }[] = [
      { label: '$(library) Library items', description: 'Skills, MCP servers, agents, hooks...', detail: 'Choose which library items every project gets' },
      { label: '$(book) Instructions', description: f('CLAUDE.md'), detail: 'Claude reads this in every project', file: f('CLAUDE.md'), text: '# My instructions for every project\n\n' },
      { label: '$(settings-gear) Settings', description: f('settings.json'), detail: 'Permissions, hooks, model and other defaults for every project', file: f('settings.json'), text: '{\n  "$schema": "https://json.schemastore.org/claude-code-settings.json"\n}\n' },
      { label: '$(plug) MCP servers file', description: claudeJson(env), detail: 'Claude Code also keeps its own state here, so edit with care', file: claudeJson(env) },
    ];
    const pick = await vscode.window.showQuickPick(rows, { placeHolder: 'Claude setup for all projects' });
    if (!pick) return;
    if (!pick.file) { if (await this.needFolder()) await this.pickItems({}); return; }
    if (!(await exists(pick.file))) {
      if (pick.text === undefined) { void info(`${pick.file} does not exist yet. Claude Code creates it.`); return; }
      this.needTrust();
      if ((await info(`${pick.file} does not exist yet. Create it?`, 'Create')) !== 'Create') return;
      await fs.mkdir(path.dirname(pick.file), { recursive: true });
      await fs.writeFile(pick.file, pick.text, { flag: 'wx' });
    }
    await this.openFile(pick.file);
  }
}

function projectSetting(): string[] {
  const l = cfg().get<string[]>('projects', []);
  return Array.isArray(l) ? l.filter((p) => typeof p === 'string' && p.trim()) : [];
}
/** Projects the user added one by one. */
export const addedProjects = () => projectSetting().map((p) => expandHome(p));
/** Found projects that the user took out of the list. */
export function hiddenProjects(): string[] {
  const l = cfg().get<string[]>('hiddenProjects', []);
  return Array.isArray(l) ? l.filter((p) => typeof p === 'string' && p.trim()).map((p) => expandHome(p)) : [];
}
