// Runs inside the VS Code extension host. No test framework: throw to fail.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const pkg = require('../../package.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function step(name, fn) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  process.stdout.write('ok\n');
}

exports.run = async function run() {
  console.log('AICockpit smoke test');
  const id = `${pkg.publisher}.${pkg.name}`;
  const ext = vscode.extensions.getExtension(id);

  await step(`extension ${id} is installed`, async () => assert.ok(ext, `extension ${id} not found`));
  await step('activates without errors', async () => { await ext.activate(); assert.equal(ext.isActive, true); });

  await step('every contributed command is registered', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = pkg.contributes.commands.map((c) => c.command).filter((c) => !registered.has(c));
    assert.deepEqual(missing, [], `not registered: ${missing.join(', ')}`);
  });

  let items = [];
  await step('rescan finds the demo workspace files', async () => {
    items = await vscode.commands.executeCommand('aicockpit.rescan');
    assert.ok(Array.isArray(items), 'rescan did not return a list');
    const kinds = new Set(items.map((i) => i.kind));
    const names = items.map((i) => i.name);
    console.log(`\n    found ${items.length} items: ${[...kinds].sort().join(', ')}`);
    assert.ok(items.length >= 6, `expected at least 6 items, got ${items.length}`);
    assert.ok(names.includes('release-notes'), 'skill release-notes missing');
    assert.ok(names.includes('reviewer'), 'agent reviewer missing');
    assert.ok(items.some((i) => i.tool === 'cursor'), 'no Cursor items found');
  });

  await step('MCP env values are masked', async () => {
    const leaked = JSON.stringify(items).includes('not-a-real-token');
    assert.equal(leaked, false, 'MCP env value appeared unmasked');
  });

  await step('the library collects items, keeps keys out, and adds a skill for all projects', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const lib = path.join(process.env.HOME, 'my-library');
    await vscode.workspace.getConfiguration('aicockpit').update('library.folder', lib, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('aicockpit.rescan');
    const skill = path.join(lib, 'skills', 'release-notes');
    assert.ok(fs.existsSync(path.join(skill, 'SKILL.md')), 'skill was not collected');
    const docs = fs.readFileSync(path.join(lib, 'mcp', 'docs.json'), 'utf8');
    assert.ok(docs.includes('${DOCS_TOKEN}') && !docs.includes('not-a-real-token'), 'MCP key reached the library');
    const texts = fs.readdirSync(path.join(lib, 'instructions'));
    assert.ok(texts.some((f) => f.endsWith('.CLAUDE.md')) && texts.some((f) => f.endsWith('.AGENTS.md')), `CLAUDE.md or AGENTS.md was not collected: ${texts}`);
    assert.ok(items.some((i) => i.tool === 'copilot'), 'no Copilot items found');
    const user = path.join(process.env.HOME, '.claude', 'skills', 'release-notes', 'SKILL.md');
    assert.equal(fs.existsSync(user), false);
    await vscode.commands.executeCommand('aicockpit.library.update', { t: 'use', target: {}, entry: { kind: 'skill', name: 'release-notes', path: skill, file: '', hash: '', problems: [] } });
    assert.ok(fs.existsSync(user), 'skill was not added at the user level');
    await vscode.commands.executeCommand('aicockpit.library.byProject');
    await vscode.commands.executeCommand('aicockpit.library.byItem');
    await vscode.commands.executeCommand('aicockpit.library.focus');
  });

  await step('items turn off and on from the Projects view', async () => {
    const fs = require('node:fs');
    const find = async (kind, name) => (await vscode.commands.executeCommand('aicockpit.rescan')).find((i) => i.kind === kind && i.name === name && i.workspaceRoot);
    const agents = await find('instructions', 'AGENTS.md');
    await vscode.commands.executeCommand('aicockpit.turnOff', { t: 'item', item: agents }, 'file');
    assert.equal(fs.existsSync(agents.path), false, 'AGENTS.md is still there');
    const off = await find('instructions', 'AGENTS.md');
    assert.equal(off.enabled, 'off');
    await vscode.commands.executeCommand('aicockpit.turnOn', { t: 'item', item: off });
    assert.ok(fs.existsSync(agents.path), 'AGENTS.md did not come back');
    await vscode.commands.executeCommand('aicockpit.turnOff', { t: 'item', item: await find('skill', 'release-notes') }, 'setting');
    const skill = await find('skill', 'release-notes');
    assert.deepEqual([skill.enabled, fs.existsSync(skill.path)], ['off', true]);
    await vscode.commands.executeCommand('aicockpit.turnOn', { t: 'item', item: skill });
    assert.equal((await find('skill', 'release-notes')).enabled, 'on');
    await vscode.commands.executeCommand('aicockpit.context.focus');
  });

  await step('a Claude plugin shows its parts and turns off in one project', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const all = async () => (await vscode.commands.executeCommand('aicockpit.rescan')).filter((i) => i.kind === 'plugin');
    const [user, ...rest] = await all();
    assert.equal(rest.length, 0);
    assert.deepEqual(user.meta.plugin.parts.map((p) => p.kind), ['skill', 'command', 'agent', 'hook', 'mcp-server']);
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = path.join(root, '.claude', 'settings.local.json');
    const before = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    const here = { ...user, workspaceRoot: root };
    await vscode.commands.executeCommand('aicockpit.turnOff', { t: 'item', item: here });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabledPlugins['review-kit@demo-tools'], false);
    assert.deepEqual((await all()).map((i) => i.enabled).sort(), ['off', 'on']);
    await vscode.commands.executeCommand('aicockpit.turnOn', { t: 'item', item: here });
    assert.deepEqual((await all()).map((i) => i.enabled), ['on']);
    if (before) fs.writeFileSync(file, before); else fs.rmSync(file);
  });

  await step('finds projects by their git folders, and one can be taken out of the list', async () => {
    const path = require('node:path');
    const cfg = () => vscode.workspace.getConfiguration('aicockpit');
    const dir = path.join(process.env.HOME, 'projects');
    const roots = async () => new Set((await vscode.commands.executeCommand('aicockpit.rescan')).map((i) => i.workspaceRoot).filter(Boolean).map((r) => path.basename(r)));
    assert.equal((await roots()).has('shop-api'), false, 'found a project before being asked to look');
    await cfg().update('extraRoots', [dir], vscode.ConfigurationTarget.Global);
    let names = await roots();
    assert.ok(names.has('shop-api') && names.has('mobile-app'), `projects not found: ${[...names]}`);
    await vscode.commands.executeCommand('aicockpit.removeProject', { t: 'project', key: path.join(dir, 'shop-api') });
    names = await roots();
    assert.ok(!names.has('shop-api') && names.has('mobile-app'), `wrong list after removing: ${[...names]}`);
    await cfg().update('hiddenProjects', undefined, vscode.ConfigurationTarget.Global);
    assert.ok((await roots()).has('shop-api'), 'the project did not come back');
  });

  await step('dashboard opens', async () => {
    await vscode.commands.executeCommand('aicockpit.dashboard');
    await sleep(500);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.equal(tab && tab.label, 'AICockpit', 'dashboard tab not active');
  });

  await step('sidebar views open', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.aicockpit');
    await vscode.commands.executeCommand('aicockpit.items.focus');
  });

  await step('print items runs', async () => { await vscode.commands.executeCommand('aicockpit.printItems'); });

  // Optional screenshot poses for the store listing. An outside script waits for each
  // "SHOT <name>" line and captures the screen; see scripts/screenshots.sh.
  if (process.env.AICOCKPIT_SMOKE_SHOTS) {
    const tidy = async () => {
      for (const c of ['workbench.action.closeAuxiliaryBar', 'notifications.clearAll', 'workbench.action.closePanel']) {
        try { await vscode.commands.executeCommand(c); } catch { /* not in every version */ }
      }
    };
    const hold = async (name) => { await tidy(); await sleep(800); console.log(`SHOT ${name}`); await sleep(6000); };
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('aicockpit.dashboard');
    await vscode.commands.executeCommand('workbench.view.extension.aicockpit');
    await sleep(2500);
    await hold('dashboard');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const skill = items.find((i) => i.name === 'release-notes');
    if (skill) await vscode.window.showTextDocument(vscode.Uri.file(skill.path), { preview: false });
    await vscode.commands.executeCommand('workbench.view.extension.aicockpit');
    await sleep(2500);
    await hold('sidebar');
    // The library, with its items open to show a checkbox per project.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('aicockpit.library.byProject');
    await vscode.commands.executeCommand('aicockpit.items.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.context.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.library.focus');
    for (const c of ['list.focusFirst', 'list.expand', 'list.focusDown', 'list.expand', 'list.focusDown', 'list.focusDown', 'list.expand']) {
      await vscode.commands.executeCommand(c);
      await sleep(300);
    }
    await sleep(1500);
    await hold('library');
    // Claude plugins in the Library view, with a checkbox per project.
    await vscode.commands.executeCommand('aicockpit.library.byItem');
    await vscode.commands.executeCommand('aicockpit.library.focus');
    await sleep(1000);
    // The last row is the plugin; open it to show its projects.
    for (const c of ['list.focusLast', 'list.expand']) {
      await vscode.commands.executeCommand(c);
      await sleep(300);
    }
    await sleep(1000);
    await hold('plugins');
    await vscode.commands.executeCommand('aicockpit.library.byProject');
    // On/off boxes in the Projects view, then the effective context. Both need a wider sidebar.
    const wider = async () => { for (let k = 0; k < 6; k++) await vscode.commands.executeCommand('workbench.action.increaseViewSize').then(() => {}, () => {}); };
    const off = items.find((i) => i.name === 'reviewer');
    if (off) await vscode.commands.executeCommand('aicockpit.turnOff', { t: 'item', item: off }, 'setting');
    await vscode.commands.executeCommand('aicockpit.library.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.items.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.items.focus');
    await wider();
    await vscode.commands.executeCommand('list.focusFirst');
    for (let k = 0; k < 34; k++) { await vscode.commands.executeCommand('list.expand'); await sleep(200); await vscode.commands.executeCommand('list.focusDown'); }
    await vscode.commands.executeCommand('list.focusFirst');
    await sleep(1000);
    await hold('switches');
    await vscode.commands.executeCommand('aicockpit.context.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.items.toggleVisibility').then(() => {}, () => {});
    await vscode.commands.executeCommand('aicockpit.context.focus');
    await wider();
    await sleep(1500);
    await hold('context');
  }
  console.log('AICockpit smoke test passed');
};
