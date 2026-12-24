import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ScanContext } from '../src/core/types';
import { defaultContext, scanAll } from '../src/services/scanner';
import { effectiveContext } from '../src/services/effective-context';
import { switchesFor } from '../src/services/switches';
import { available, findClaude, installArgs, marketplaceArgs, runner } from '../src/plugins/cli';
import { needsInstall, placeNote, pluginItems, pluginNote, pluginOf, readPlugins, setPlugin } from '../src/plugins/plugins';
import { pluginParts } from '../src/plugins/parts';

let tmp: string, home: string, cd: string, a: string, b: string, ctx: ScanContext, env: { claudeDir: string; backupDir: string };
const put = async (f: string, t: unknown) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, typeof t === 'string' ? t : JSON.stringify(t)); };
const json = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));
const read = () => readPlugins([a, b], ctx);
const cache = (id: string) => path.join(cd, 'plugins/cache', id);
const rows = async () => Object.fromEntries((await pluginItems(await read(), [a, b], ctx)).map((i) => [`${i.workspaceRoot ? path.basename(i.workspaceRoot) : '~'}/${pluginOf(i)!.id}`, i]));
const local = (r: string) => path.join(r, '.claude/settings.local.json');

/** "one" is installed for the user, "two" for project a only. */
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-plug-')));
  home = path.join(tmp, 'home'); cd = path.join(home, '.claude'); a = path.join(tmp, 'a'); b = path.join(tmp, 'b');
  await fs.mkdir(a); await fs.mkdir(b);
  ctx = defaultContext({ home, claudeDir: cd, managedDir: path.join(tmp, 'managed') });
  env = { claudeDir: cd, backupDir: path.join(tmp, 'bak') };
  await put(path.join(cache('one'), '.claude-plugin/plugin.json'), { name: 'uno', description: 'First' });
  await put(path.join(cache('one'), 'skills/s/SKILL.md'), '---\ndescription: does s\n---\n');
  await put(path.join(cache('one'), 'commands/db/go.md'), 'x');
  await put(path.join(cache('two'), 'agents/r.md'), '---\nname: rev\n---\n');
  await put(path.join(cd, 'plugins/installed_plugins.json'), { version: 2, plugins: {
    'one@m': [{ scope: 'user', installPath: cache('one'), version: '1.0' }],
    'two@m': [{ scope: 'local', projectPath: a, installPath: cache('two'), version: '2.0' }],
  } });
  await put(path.join(cd, 'settings.json'), '{\n  // mine\n  "enabledPlugins": { "one@m": true }\n}\n');
  await put(local(a), { enabledPlugins: { 'two@m': true } });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('plugins', () => {
  it('lists plugins where they are installed or named, with what they contain', async () => {
    const r = await rows();
    expect(Object.keys(r).sort()).toEqual(['a/two@m', '~/one@m']);
    expect(r['~/one@m']).toMatchObject({ enabled: 'on', scope: 'user', name: 'one', description: 'First', problems: [] });
    expect(pluginOf(r['~/one@m'])!.parts.map((p) => `${p.kind} ${p.name}`)).toEqual(['skill s', 'command db:go']);
    expect(pluginNote(pluginOf(r['a/two@m'])!)).toBe('1 agent · m');
    expect((await scanAll([a, b], ctx)).filter((i) => i.kind === 'plugin')).toHaveLength(2);
  });

  it('uses the closest settings file that names a plugin, and managed settings above all', async () => {
    const at = async (root?: string) => { const s = await read(); return s.state(s.get('one@m')!, root); };
    expect(await at(b)).toMatchObject({ on: true, by: 'user' });
    await put(path.join(b, '.claude/settings.json'), { enabledPlugins: { 'one@m': false } });
    expect(await at(b)).toMatchObject({ on: false, by: 'project' });
    await put(local(b), { enabledPlugins: { 'one@m': true } });
    expect(await at(b)).toMatchObject({ on: true, by: 'local' });
    await put(path.join(tmp, 'managed/managed-settings.d/10.json'), { enabledPlugins: { 'one@m': false } });
    expect(await at(b)).toMatchObject({ on: false, by: 'managed' });
    expect(switchesFor((await rows())['~/one@m'])).toEqual([]);
    await expect(setPlugin(await read(), 'one@m', true, b, env)).rejects.toThrow(/organization/);
  });

  it('turns a plugin off in one project, then lets it follow the user level again', async () => {
    await setPlugin(await read(), 'one@m', false, b, env);
    expect(await json(local(b))).toEqual({ enabledPlugins: { 'one@m': false } });
    const s = await read(), p = s.get('one@m')!;
    expect([s.loads(p), s.loads(p, a), s.loads(p, b)]).toEqual([true, true, false]);
    expect(placeNote(s, p, b)).toBe('turned off here');
    expect((await rows())['b/one@m']).toMatchObject({ enabled: 'off', scope: 'local' });
    await setPlugin(s, 'one@m', true, b, env);
    expect((await json(local(b))).enabledPlugins).toEqual({});
    expect((await rows())['b/one@m']).toBeUndefined();
    await setPlugin(await read(), 'one@m', false, undefined, env);
    const text = await fs.readFile(path.join(cd, 'settings.json'), 'utf8');
    expect(text).toContain('// mine');
    expect(text).toContain('"one@m": false');
  });

  it('knows when a plugin has to be installed first', async () => {
    const s = await read(), two = s.get('two@m')!;
    expect([needsInstall(s, two, a), needsInstall(s, two, b), needsInstall(s, two)]).toEqual([false, true, true]);
    await expect(setPlugin(s, 'two@m', true, b, env)).rejects.toThrow(/not installed here/);
    await put(path.join(b, '.claude/settings.json'), { enabledPlugins: { 'two@m': true } });
    const row = (await rows())['b/two@m'];
    expect(pluginOf(row)!.missing).toBe(true);
    expect(row.problems[0]).toMatch(/not installed here/);
    // An install in a project that is not shown still appears once.
    const only = await pluginItems(await readPlugins([b], ctx), [], ctx);
    expect(only.map((i) => [pluginOf(i)!.id, pluginOf(i)!.elsewhere])).toEqual([['one@m', undefined], ['two@m', [a]]]);
  });

  it('respects plugins that need each other', async () => {
    await put(path.join(cache('two'), '.claude-plugin/plugin.json'), { name: 'two', dependencies: ['one'] });
    await expect(setPlugin(await read(), 'one@m', false, a, env)).rejects.toThrow(/"two" needs "one"/);
    await put(local(a), { enabledPlugins: { 'one@m': false, 'two@m': false } });
    await setPlugin(await read(), 'two@m', true, a, env);
    expect(await json(local(a))).toEqual({ enabledPlugins: { 'two@m': true } });
  });

  it('finds plugin folders, claude.ai plugins and plugins in a local marketplace', async () => {
    await put(path.join(cd, 'skills/x/.claude-plugin/plugin.json'), { name: 'mine' });
    await put(path.join(a, '.claude/skills/y/.claude-plugin/plugin.json'), { name: 'ours', defaultEnabled: false });
    await put(path.join(cd, 'plugins/synced/acct/f/.claude-plugin/plugin.json'), { name: 'cloud' });
    await put(path.join(tmp, 'mk/.claude-plugin/marketplace.json'), { name: 'loc', plugins: [{ name: 'here', source: './here', skills: './extra' }] });
    await put(path.join(tmp, 'mk/here/extra/z/SKILL.md'), 'x');
    await put(path.join(cd, 'plugins/known_marketplaces.json'), { loc: { source: { source: 'directory', path: path.join(tmp, 'mk') }, installLocation: path.join(tmp, 'mk') } });
    await put(path.join(cd, 'settings.json'), { enabledPlugins: { 'here@loc': true } });
    const r = await rows();
    expect(Object.fromEntries(Object.entries(r).map(([k, i]) => [k, i.enabled]))).toEqual({ '~/one@m': 'off', 'a/two@m': 'on', '~/mine@skills-dir': 'on', 'a/ours@skills-dir': 'off', '~/cloud@synced': 'on', '~/here@loc': 'on' });
    expect(pluginOf(r['~/here@loc'])).toMatchObject({ missing: undefined, parts: [{ kind: 'skill', name: 'z' }] });
    await put(path.join(cd, 'plugins/synced/acct/f.meta.json'), { installation_preference: 'required' });
    expect(switchesFor((await rows())['~/cloud@synced'])).toEqual([]);
    const s = await read();
    expect([s.fits(s.get('ours@skills-dir')!, a), s.fits(s.get('ours@skills-dir')!, b)]).toEqual([true, false]);
  });

  it('shows what plugins add to the effective context, and dims a plugin that is off', async () => {
    const show = async (root: string) => effectiveContext(await scanAll([a, b], ctx), root, 'claude-code').map((e) => `${e.state} ${e.section} ${e.item.name}: ${e.how || e.reason}`);
    await setPlugin(await read(), 'one@m', false, b, env);
    expect(await show(a)).toEqual(['used skill uno:s: when a task matches its description, or when you type /uno:s', 'used skill uno:db:go: command, when you type /uno:db:go', 'used agent two:rev: when a task matches its description']);
    expect(await show(b)).toEqual(['off skill one: plugin, turned off']);
    expect(effectiveContext(await scanAll([a, b], ctx), a, 'cursor')).toEqual([]);
  });
});

describe('plugin contents', () => {
  it('follows the manifest rules and never leaves the plugin folder', async () => {
    const d = path.join(tmp, 'x');
    await put(path.join(tmp, 'secret/SKILL.md'), 'x'); await put(path.join(d, 'agents/skipped.md'), 'x'); await put(path.join(d, 'my/a.md'), 'x');
    await put(path.join(d, '.mcp.json'), { db: { command: 'node', env: { KEY: 'not-a-real-key' } } });
    await put(path.join(d, 'hooks/hooks.json'), { hooks: { Stop: [{ hooks: [{ type: 'command' }, { type: 'command' }] }] } });
    const parts = await pluginParts(d, { name: 'x', skills: ['../secret'], agents: './my/a.md', commands: { hi: { content: 'hello', description: 'Hi' } }, hooks: { Stop: [{ hooks: [{}] }] }, mcpServers: { web: { url: 'https://example.com' } }, lspServers: { go: { extensionToLanguage: { '.go': 'go' } } } });
    expect(parts.map((p) => [p.kind, p.name, p.description])).toEqual([['command', 'hi', 'Hi'], ['agent', 'a', undefined], ['hook', 'Stop', '3 hooks'], ['mcp-server', 'db', 'runs on this computer'], ['mcp-server', 'web', 'remote'], ['lsp-server', 'go', '.go']]);
    expect(JSON.stringify(parts)).not.toContain('not-a-real-key');
  });
  it('reads a plugin that is a single skill', async () => {
    await put(path.join(tmp, 'one-skill/SKILL.md'), '---\nname: solo\n---\n');
    expect((await pluginParts(path.join(tmp, 'one-skill'), undefined)).map((p) => p.name)).toEqual(['solo']);
  });
});

describe('claude command', () => {
  it('passes on only plain names', () => {
    expect(installArgs('a-b@m.x', 'local')).toEqual(['plugin', 'install', 'a-b@m.x', '--scope', 'local']);
    for (const bad of ['--yes@m', 'a@m;ls', 'a b@m', 'a', 'a@-m']) expect(() => installArgs(bad, 'user'), bad).toThrow();
    expect(marketplaceArgs(' o/r ')).toEqual(['plugin', 'marketplace', 'add', 'o/r']);
    for (const bad of ['', '--scope', 'a b']) expect(() => marketplaceArgs(bad), bad).toThrow();
  });
  it.skipIf(process.platform === 'win32')('finds claude without looking in the current folder, and reports its errors', async () => {
    const bin = path.join(tmp, 'bin/claude');
    await put(bin, '#!/bin/sh\nif [ "$2" = list ]; then echo \'{"available":[{"pluginId":"x@m","name":"x","marketplaceName":"m","installCount":1},{"pluginId":"--y@m"},{"pluginId":"z@m","name":"z","marketplaceName":"m","installCount":5}]}\'; else echo "Installing..."; echo "× Failed to install: no such plugin" >&2; exit 1; fi\n');
    expect(await findClaude(undefined, home, { PATH: `.:${path.dirname(bin)}` })).not.toBe(bin);
    await fs.chmod(bin, 0o755);
    expect(await findClaude(undefined, home, { PATH: `.:${path.dirname(bin)}` })).toBe(bin);
    expect(await findClaude(path.join(tmp, 'nope'), home, { PATH: path.dirname(bin) })).toBeUndefined();
    expect((await available(runner(bin), tmp)).map((x) => x.id)).toEqual(['z@m', 'x@m']);
    await expect(runner(bin)(installArgs('q@m', 'user'), tmp)).rejects.toThrow('Failed to install: no such plugin');
  });
});
