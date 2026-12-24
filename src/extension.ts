import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { Store } from './core/store';
import type { AgentItem, Tool } from './core/types';
import { defaultContext, scanAll } from './services/scanner';
import { dashboardHtml, toRows } from './webview/dashboard-html';
import { annotateGit } from './services/git-status';
import { COMBINE_NOTE, effectiveContext, renderContext, toolsInUse } from './services/effective-context';
import { healthIssues } from './services/health';
import { pluginOf, readPlugins } from './plugins/plugins';
import { discoverProjects, expandHome, mergeRoots, type FoundProject } from './services/roots';
import { TOOL_DIRS, TOOL_HOMES, TOOL_LABEL, TOOL_ROOT_FILES } from './core/tools';
import * as os from 'os';
import * as path from 'path';
import { statSafe } from './core/fsutil';
import { addedProjects, hiddenProjects, LibraryController } from './library/controller';
import { createItem, type NewKind } from './services/templates';
import type { SwitchKind } from './services/switches';
import { setMcpjsonServerApproval, setSkillOverride, type SkillState } from './services/writer';
import { dimProvider } from './views/dimmed';
import { switchItem } from './switch-command';
import type { LibNode } from './views/library-provider';
import { AgentTreeProvider, hasStates, Node } from './views/tree-provider';
import { ContextTreeProvider } from './views/context-provider';

export function activate(context: vscode.ExtensionContext) {
  const store = new Store();
  const tree = new AgentTreeProvider(store);
  const out = vscode.window.createOutputChannel('AICockpit');
  let dashboard: vscode.WebviewPanel | undefined;

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'aicockpit.dashboard';
  status.show();
  context.subscriptions.push(status);

  /** Folders outside the workspace that the user chose to scan (machine-scoped, so a workspace cannot add them). */
  function extraRoots(): string[] {
    const list = vscode.workspace.getConfiguration('aicockpit').get<string[]>('extraRoots', []);
    return Array.isArray(list) ? list.filter((r) => typeof r === 'string' && r.trim()).map((r) => expandHome(r)) : [];
  }

  // Looking for projects can take seconds, so the last result is kept and shown until a new search is done.
  type Found = { key: string; projects: FoundProject[] };
  let found: Found = context.globalState.get<Found>('foundProjects') ?? { key: '', projects: [] };
  let searchedFor = '';
  let search: Promise<void> | undefined;
  const searchDepth = () => vscode.workspace.getConfiguration('aicockpit').get('extraRootDepth', 5);
  const searchKey = () => JSON.stringify([extraRoots(), searchDepth()]);

  /** Looks for projects in the folders the user chose. */
  function findProjects(): Promise<void> {
    return search ??= (async () => {
      const key = searchKey();
      searchedFor = key;
      const r = await vscode.window.withProgress({ location: { viewId: 'aicockpit.items' } }, () => discoverProjects(extraRoots(), { maxDepth: searchDepth(), home: os.homedir() }));
      if (r.truncated) void vscode.window.showWarningMessage(`AICockpit: there are more than ${r.projects.length} projects in the folders you chose, so only the first ${r.projects.length} are listed. Choose a smaller folder, or add projects one by one.`);
      found = { key, projects: r.projects };
      await context.globalState.update('foundProjects', found);
    })().finally(() => { search = undefined; });
  }

  async function projectRoots(): Promise<string[]> {
    const open = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const added = addedProjects();
    // Projects added one by one always show, even without agent files yet.
    const chosen = [...open];
    for (const p of added) if (!chosen.includes(p) && (await statSafe(p))?.isDirectory()) chosen.push(p);
    const finding = extraRoots().length > 0;
    const hidden = hiddenProjects();
    const list = finding && found.key === searchKey() ? found.projects.filter((p) => !hidden.includes(p.root)) : [];
    const there = await Promise.all(list.map(async (p) => !!(await statSafe(p.root))?.isDirectory()));
    tree.info = { open: new Set(open), added: new Set(added), finding };
    return mergeRoots(chosen, list.filter((_, k) => there[k]));
  }

  // Git is asked once per file. For projects that are not open the answer is kept until the next Rescan.
  const gitSeen = new Map<string, Record<string, unknown>>();
  async function addGit(items: AgentItem[]) {
    if (!vscode.workspace.isTrusted) return;
    await annotateGit(items);
    for (const { path: p, meta } of items) gitSeen.set(p, { git: meta.git, linkTarget: meta.linkTarget, gitRemote: meta.gitRemote });
  }

  async function scan() {
    const cfg = vscode.workspace.getConfiguration('aicockpit');
    const roots = await projectRoots();
    const ctx = defaultContext({ maxDepth: cfg.get('scanDepth', 4), maskSecrets: cfg.get('maskSecrets', true) });
    const plugins = await readPlugins(roots, ctx);
    const items = await scanAll(roots, ctx, plugins);
    library.plugins.set = plugins;
    library.useRoots(roots);
    const mine = (i: AgentItem) => !i.workspaceRoot || tree.info.open.has(i.workspaceRoot);
    // Installed plugins live in Claude's own folder, so a git badge would say nothing about them.
    const files = items.filter((i) => i.kind !== 'plugin');
    await addGit(files.filter(mine));
    const later = files.filter((i) => !mine(i) && !gitSeen.has(i.path));
    for (const i of files) if (!mine(i)) Object.assign(i.meta, gitSeen.get(i.path));
    store.set(items, roots);
    // The status bar is about this window, not about every project on the computer.
    const here = store.listed().filter(mine);
    const issues = healthIssues(here).length;
    status.text = issues ? `$(warning) AICockpit: ${here.length} items, ${issues} issues` : `$(hubot) AICockpit: ${here.length}`;
    status.tooltip = 'Agent files used in this window. Click to open the AICockpit dashboard';
    status.backgroundColor = issues ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    // The Library lists every project too, in the same order as the Projects view.
    const { shown, empty } = store.projects(tree.info.open, tree.info.added);
    await library.refresh([...shown, ...empty], new Set(empty));
    if (later.length) void addGit(later).then(() => { if (store.all() === items) store.set(items, roots); });
    return items;
  }

  let queue: Promise<unknown> = Promise.resolve();
  /** Reads everything again. One scan at a time, so an older one never replaces a newer one. */
  function rescan(): Promise<AgentItem[]> {
    const next = queue.then(scan, scan);
    queue = next.catch(() => undefined);
    if (extraRoots().length && searchedFor !== searchKey()) void library.guard(async () => { await findProjects(); await rescan(); });
    return next;
  }
  /** Also looks for new projects and asks git again. */
  async function rescanAll() {
    gitSeen.clear();
    if (extraRoots().length) await findProjects();
    return rescan();
  }

  let timer: NodeJS.Timeout | undefined;
  const debounced = () => { clearTimeout(timer); timer = setTimeout(() => void rescan(), 400); };

  const library = new LibraryController(context, out, rescan, debounced);
  // ~/.claude.json changes too often to watch, so look again when the user comes back to the window.
  let last = Date.now();
  context.subscriptions.push(vscode.window.onDidChangeWindowState((w) => {
    if (w.focused && (library.folder() || extraRoots().length) && Date.now() - last > 60_000) { last = Date.now(); debounced(); }
  }));

  const patterns = [
    `**/{${TOOL_ROOT_FILES.join(',')}}`, `**/{${TOOL_DIRS.join(',')}}/**`,
    '**/.github/{copilot-instructions.md,instructions/**,agents/**,prompts/**,skills/**}', '**/.vscode/mcp.json',
  ];
  for (const p of patterns) {
    const w = vscode.workspace.createFileSystemWatcher(p);
    w.onDidCreate(debounced); w.onDidChange(debounced); w.onDidDelete(debounced);
    context.subscriptions.push(w);
  }
  // Plugins and their switches also change from inside Claude Code.
  const claude = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(defaultContext().claudeDir), '{settings.json,plugins/installed_plugins.json}'));
  claude.onDidCreate(debounced); claude.onDidChange(debounced); claude.onDidDelete(debounced);
  context.subscriptions.push(claude);
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(debounced), vscode.workspace.onDidGrantWorkspaceTrust(debounced));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('aicockpit')) debounced();
  }));

  async function saveExtraRoots(list: string[]) {
    await vscode.workspace.getConfiguration('aicockpit').update('extraRoots', list, vscode.ConfigurationTarget.Global);
  }

  const view = vscode.window.createTreeView('aicockpit.items', { treeDataProvider: tree, showCollapseAll: true, manageCheckboxStateManually: true });
  /** Switches items, then rescans; a cancelled or failed switch puts the checkbox back. */
  const setOn = (nodes: (Node | undefined)[], on: boolean, how?: SwitchKind) => library.guard(async () => {
    try {
      for (const n of nodes) if (n?.t === 'item') await switchItem(n.item, on, library, how);
    } finally { tree.refresh(); await rescan(); }
  });

  context.subscriptions.push(
    view,
    view.onDidChangeCheckboxState(async (e) => {
      for (const [n, state] of e.items) await setOn([n], state === vscode.TreeItemCheckboxState.Checked);
    }),
    vscode.window.registerFileDecorationProvider(dimProvider),
    vscode.commands.registerCommand('aicockpit.turnOn', (n?: Node) => setOn([n], true)),
    vscode.commands.registerCommand('aicockpit.turnOff', (n?: Node, how?: unknown) => setOn([n], false, how === 'setting' || how === 'file' ? how : undefined)),
    vscode.window.createTreeView('aicockpit.context', { treeDataProvider: new ContextTreeProvider(store), showCollapseAll: true }),
    vscode.commands.registerCommand('aicockpit.rescan', rescanAll),
    vscode.commands.registerCommand('aicockpit.new', async (n?: Node) => {
      if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('AICockpit: creating files is disabled in untrusted workspaces.'); return; }
      const folders = n?.t === 'project' && n.key ? [n.key] : (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
      if (!folders.length) { void vscode.window.showInformationMessage('AICockpit: open a folder first, or right-click a project in the Projects view.'); return; }
      const kinds: { label: string; k: NewKind }[] = [
        { label: 'Claude Code skill', k: 'skill' }, { label: 'Claude Code agent', k: 'agent' },
        { label: 'Claude Code command', k: 'command' }, { label: 'Cursor rule', k: 'cursor-rule' },
      ];
      const kind = await vscode.window.showQuickPick(kinds, { placeHolder: 'What do you want to create?' });
      if (!kind) return;
      const folder = folders.length === 1 ? folders[0] : (await vscode.window.showWorkspaceFolderPick())?.uri.fsPath;
      if (!folder) return;
      const name = await vscode.window.showInputBox({ prompt: 'Name (lowercase, digits, hyphens)', validateInput: (v) => (/^[a-z0-9][a-z0-9-]{0,63}$/.test(v) ? undefined : 'Use lowercase letters, digits and hyphens') });
      if (!name) return;
      try {
        const file = await createItem(kind.k, folder, name);
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
        void rescan();
      } catch (e: any) { void vscode.window.showErrorMessage(`AICockpit: ${e.message}`); }
    }),
    vscode.commands.registerCommand('aicockpit.dashboard', () => {
      if (dashboard) { dashboard.reveal(); return; }
      const panel = vscode.window.createWebviewPanel('aicockpit.dashboard', 'AICockpit', vscode.ViewColumn.Active, { enableScripts: true });
      dashboard = panel;
      const known = () => new Set(store.listed().map((i) => i.path));
      panel.webview.html = dashboardHtml(store.listed(), randomBytes(16).toString('hex'), panel.webview.cspSource);
      // Push new rows instead of replacing the page, so search, filters and sort stay as they were.
      const sub = store.onDidChange(() => void panel.webview.postMessage({ type: 'rows', rows: toRows(store.listed()) }));
      panel.onDidDispose(() => { sub.dispose(); dashboard = undefined; });
      panel.webview.onDidReceiveMessage((m) => {
        if (m?.type === 'open' && typeof m.path === 'string' && known().has(m.path)) void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(m.path));
      });
    }),
    vscode.commands.registerCommand('aicockpit.plugins.install', (n?: LibNode) => library.guard(() => library.plugins.install(n?.t === 'plugins' ? n.target : undefined))),
    vscode.commands.registerCommand('aicockpit.plugins.addMarketplace', () => library.guard(() => library.plugins.addMarketplace())),
    vscode.commands.registerCommand('aicockpit.plugins.useIn', (n?: Node | LibNode) => library.guard(() => library.plugins.choosePlaces(n?.t === 'item' ? pluginOf(n.item)?.id : n?.t === 'plugin' ? n.plugin.id : undefined))),
    vscode.commands.registerCommand('aicockpit.plugins.installHere', (n?: Node) => setOn([n], true)),
    vscode.commands.registerCommand('aicockpit.plugins.update', (n?: Node) => library.guard(() => (n?.t === 'item' ? library.plugins.update(n.item) : undefined))),
    vscode.commands.registerCommand('aicockpit.plugins.uninstall', (n?: Node) => library.guard(() => (n?.t === 'item' ? library.plugins.uninstall(n.item) : undefined))),
    vscode.commands.registerCommand('aicockpit.effectiveContext', async () => {
      const folders = vscode.workspace.workspaceFolders ?? [];
      const folder = folders.length <= 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
      if (!folder) { void vscode.window.showInformationMessage('AICockpit: open a folder first.'); return; }
      const pick = await vscode.window.showQuickPick(toolsInUse(store.all(), folder.uri.fsPath).map((t) => ({ label: TOOL_LABEL[t], t })), { placeHolder: 'Which tool?' });
      if (!pick) return;
      const content = renderContext(effectiveContext(store.all(), folder.uri.fsPath, pick.t), pick.label, folder.uri.fsPath, COMBINE_NOTE[pick.t]);
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
      await vscode.window.showTextDocument(doc, { preview: true });
    }),
    vscode.commands.registerCommand('aicockpit.addScanFolder', async () => {
      const current = vscode.workspace.getConfiguration('aicockpit').get<string[]>('extraRoots', []) ?? [];
      const home = os.homedir();
      const HOME = 'Search My Home Folder', PICK = 'Choose Folders...';
      const answer = await vscode.window.showInformationMessage('Find your projects automatically?', {
        modal: true,
        detail: `AICockpit looks for git repos and folders with agent files, up to ${searchDepth()} folders deep, and lists them under Projects. It looks again when the editor starts and when you click Rescan.\n\n`
          + 'It only reads, skips hidden folders, caches and system folders, and nothing leaves your computer.'
          + (library.folder() && vscode.workspace.getConfiguration('aicockpit').get('library.autoCollect', true) ? ' Agent files in the projects it finds are also copied into your library.' : '')
          + (process.platform === 'darwin' ? '\n\nFor your home folder, macOS may ask if this editor can access Desktop, Documents and Downloads. If you say no, projects in there are not found.' : ''),
      }, HOME, PICK);
      if (!answer) return;
      let picked = [home];
      if (answer === PICK) {
        const dirs = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, defaultUri: vscode.Uri.file(home), openLabel: 'Find Projects Here' });
        if (!dirs?.length) return;
        picked = dirs.map((u) => u.fsPath);
      }
      const next = [...current];
      for (const p of picked) if (!next.map((r) => expandHome(r)).includes(p)) next.push(p === home ? '~' : p);
      if (next.length === current.length) await rescanAll(); // already in the list, so look again
      else await saveExtraRoots(next); // the settings change triggers a search
    }),
    vscode.commands.registerCommand('aicockpit.removeScanFolder', async () => {
      const current = vscode.workspace.getConfiguration('aicockpit').get<string[]>('extraRoots', []) ?? [];
      if (!current.length) { void vscode.window.showInformationMessage('AICockpit: not looking for projects in any folder.'); return; }
      const drop = await vscode.window.showQuickPick(current, { canPickMany: true, placeHolder: 'Stop looking for projects in these folders (no files are touched)' });
      if (!drop?.length) return;
      await saveExtraRoots(current.filter((r) => !drop.includes(r)));
    }),
    vscode.commands.registerCommand('aicockpit.revealConfigFolder', async () => {
      const ctx = defaultContext();
      const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
      const candidates = [
        { label: 'Claude Code (user)', p: ctx.claudeDir },
        ...Object.entries(TOOL_HOMES).flatMap(([t, dirs]) => dirs.map((d) => ({ label: `${TOOL_LABEL[t as Tool]} (user)`, p: d(ctx) }))),
        ...folders.flatMap((f) => [
          { label: `Claude Code (${path.basename(f)})`, p: path.join(f, '.claude') },
          ...TOOL_DIRS.filter((d) => d !== '.claude').map((d) => ({ label: `${d} (${path.basename(f)})`, p: path.join(f, d) })),
        ]),
      ];
      const present = (await Promise.all(candidates.map(async (c) => ((await statSafe(c.p))?.isDirectory() ? c : undefined)))).filter((c): c is (typeof candidates)[number] => c !== undefined);
      if (!present.length) { void vscode.window.showInformationMessage('AICockpit: no AI tool config folders found.'); return; }
      const pick = await vscode.window.showQuickPick(present.map((c) => ({ label: c.label, description: c.p })), { placeHolder: 'Reveal which config folder?' });
      if (pick?.description) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(pick.description));
    }),
    vscode.commands.registerCommand('aicockpit.openProject', (n?: Node) => {
      if (n?.t === 'project' && n.key) void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(n.key), { forceNewWindow: true });
    }),
    vscode.commands.registerCommand('aicockpit.open', (n: Node) => {
      if (n.t === 'item') void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(n.item.path));
    }),
    vscode.commands.registerCommand('aicockpit.reveal', (n: Node) => {
      const p = n?.t === 'item' ? n.item.path : n?.t === 'project' ? n.key : '';
      if (p) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p));
    }),
    vscode.commands.registerCommand('aicockpit.toggle', async (n?: Node) => {
      if (n?.t !== 'item') return;
      const i = n.item;
      if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('AICockpit: toggles are disabled in untrusted workspaces.'); return; }
      if (!hasStates(i) || !i.workspaceRoot) return;
      const root = i.workspaceRoot;
      const { backupDir } = library.env();
      if (i.kind === 'skill') {
        const pick = await vscode.window.showQuickPick(['on', 'name-only', 'user-invocable-only', 'off'], { placeHolder: `State for skill ${i.name}` });
        if (pick) await library.guard(() => library.locked(() => setSkillOverride(root, i.name, pick as SkillState, backupDir)));
      } else {
        const pick = await vscode.window.showQuickPick(['Approve', 'Reject'], { placeHolder: `.mcp.json server ${i.name}` });
        if (pick) await library.guard(() => library.locked(() => setMcpjsonServerApproval(root, i.name, pick === 'Approve', backupDir)));
      }
      void rescan();
    }),
    vscode.commands.registerCommand('aicockpit.printItems', async () => {
      await rescan();
      const items = store.listed();
      out.clear();
      for (const i of items) out.appendLine(`${i.tool}\t${i.kind}\t${i.scope}\t${i.name}\t${i.path}`);
      out.show();
    }),
    out,
  );

  void rescan();
}

export function deactivate() {}
