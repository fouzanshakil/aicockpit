import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AgentItem, Tool } from '../src/core/types';
import { defaultContext, scanAll } from '../src/services/scanner';
import { annotateContext, effectiveContext, renderContext } from '../src/services/effective-context';
import { globMatch, switchesFor, turnOff, turnOn, type SwitchEnv } from '../src/services/switches';
import { collect, install, listLibrary, scanTarget, stateOf } from '../src/library/library';

let tmp: string, home: string, root: string, env: SwitchEnv;
const put = async (f: string, t: string) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, t); };
const p = (...s: string[]) => path.join(root, ...s);
const read = (f: string) => fs.readFile(f, 'utf8');
const scan = () => scanAll([root], defaultContext({ home, claudeDir: path.join(home, '.claude') }));
const get = async (kind: string, name: string, user = false): Promise<AgentItem> => {
  const hit = (await scan()).filter((i) => i.kind === kind && i.name === name && !i.workspaceRoot === user);
  expect(hit.map((i) => i.path), `${kind} ${name}`).toHaveLength(1);
  return hit[0];
};
const skill = (name: string, extra = '') => `---\nname: ${name}\ndescription: d\n${extra}---\nbody ${name}`;
const ctx = async (tool: Tool) => Object.fromEntries(effectiveContext(await scan(), root, tool)
  .map((e) => [(e.item.workspaceRoot ? path.relative(root, e.item.path) : '~' + path.relative(home, e.item.path)).split(path.sep).join('/'), e]));
const states = async (tool: Tool) => Object.fromEntries(Object.entries(await ctx(tool)).map(([k, e]) => [k, e.state]));

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-switch-')));
  home = path.join(tmp, 'home'); root = path.join(tmp, 'p');
  env = { home, claudeDir: path.join(home, '.claude'), backupDir: path.join(tmp, 'bak') };
  await fs.mkdir(root); await fs.mkdir(home);
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('switches', () => {
  it('turns Claude items off through settings and back on, and keeps comments', async () => {
    await put(p('CLAUDE.md'), 'x'); await put(p('.claude/rules/r.md'), 'x'); await put(p('.claude/agents/a.md'), '---\nname: a\n---\n');
    await put(p('.claude/skills/s/SKILL.md'), skill('s')); await put(p('.mcp.json'), '{"mcpServers":{"m":{"command":"x"}}}');
    const before = '{\n  // mine\n  "permissions": { "deny": ["Bash(rm:*)"] }\n}\n';
    await put(p('.claude/settings.local.json'), before);
    const all = [['instructions', 'CLAUDE.md'], ['rule', 'r'], ['agent', 'a'], ['skill', 's'], ['mcp-server', 'm']];
    for (const [k, n] of all) { await turnOff(await get(k, n), 'setting', env); expect((await get(k, n)).enabled, n).toBe('off'); }
    const text = await read(p('.claude/settings.local.json'));
    expect(text).toContain('// mine');
    expect(text).toContain('Bash(rm:*)');
    expect(JSON.parse(text.replace(/\/\/ mine/, ''))).toMatchObject({ skillOverrides: { s: 'off' }, disabledMcpjsonServers: ['m'], claudeMdExcludes: [p('CLAUDE.md'), p('.claude/rules/r.md')] });
    for (const [k, n] of all) { await turnOn(await get(k, n), env); expect((await get(k, n)).enabled, n).not.toBe('off'); }
    expect(await read(p('CLAUDE.md'))).toBe('x');
  });

  it('turns any file off by its name and back on, in every tool', async () => {
    const files = { 'AGENTS.md': ['instructions', 'AGENTS.md'], '.cursor/rules/c.mdc': ['rule', 'c'], '.agents/skills/k/SKILL.md': ['skill', 'k'], '.github/instructions/g.instructions.md': ['rule', 'g'], 'sub/AGENTS.md': ['instructions', 'sub/AGENTS.md'], '.claude/commands/x.md': ['command', 'x'], '.windsurfrules': ['instructions', '.windsurfrules'] };
    for (const f of Object.keys(files)) await put(p(f), f.endsWith('SKILL.md') ? skill('k') : `---\nalwaysApply: true\n---\n${f}`);
    for (const [f, [k, n]] of Object.entries(files)) {
      const text = await read(p(f));
      await turnOff(await get(k, n), 'file', env);
      const i = await get(k, n);
      expect([i.path, i.enabled]).toEqual([p(f) + '.off', 'off']);
      await turnOn(i, env);
      expect((await get(k, n)).enabled).toBe('on');
      expect(await read(p(f))).toBe(text);
    }
  });

  it('never overwrites a file, and leaves linked folders outside the project alone', async () => {
    await put(p('AGENTS.md'), 'one'); await put(p('AGENTS.md.off'), 'two');
    const on = (await scan()).find((i) => i.path === p('AGENTS.md'))!;
    await expect(turnOff(on, 'file', env)).rejects.toThrow(/already exists/);
    expect([await read(p('AGENTS.md')), await read(p('AGENTS.md.off'))]).toEqual(['one', 'two']);
    await put(path.join(tmp, 'shared/z/SKILL.md'), skill('z'));
    await fs.mkdir(p('.claude')); await fs.symlink(path.join(tmp, 'shared'), p('.claude/skills'));
    await expect(turnOff(await get('skill', 'z'), 'file', env)).rejects.toThrow(/outside this project/);
  });

  it('reports a wider setting that still turns an item off', async () => {
    await put(p('CLAUDE.md'), 'x'); await put(p('.claude/settings.json'), '{"claudeMdExcludes":["**/CLAUDE.md"]}');
    await expect(turnOn(await get('instructions', 'CLAUDE.md'), env)).rejects.toThrow(/settings\.json also turns/);
  });

  it('uses the on/off key of other tools for MCP servers', async () => {
    await put(p('.codex/config.toml'), '# keep\n[mcp_servers.cx]\ncommand = "x"\n'); await put(p('.roo/mcp.json'), '{"mcpServers":{"rr":{"command":"x"}}}'); await put(p('.cursor/mcp.json'), '{"mcpServers":{"cu":{"command":"x"}}}');
    for (const n of ['cx', 'rr']) {
      await turnOff(await get('mcp-server', n), 'setting', env); expect((await get('mcp-server', n)).enabled).toBe('off');
      await turnOn(await get('mcp-server', n), env); expect((await get('mcp-server', n)).enabled).not.toBe('off');
    }
    expect(await read(p('.codex/config.toml'))).toContain('# keep');
    expect(switchesFor(await get('mcp-server', 'cu'))).toEqual([]);
  });

  it('keeps an item that is off in the library, unchanged', async () => {
    await put(p('AGENTS.md'), 'x'); await put(p('.claude/skills/s/SKILL.md'), skill('s'));
    const lib = path.join(tmp, 'lib'), le = { ...env, tools: ['claude-code' as const] }, t = { root, label: 'p' };
    for (const [k, n] of [['instructions', 'AGENTS.md'], ['skill', 's']]) await turnOff(await get(k, n), 'file', env);
    await collect([{ target: t, installed: await scanTarget(t, le) }], lib, le, async () => {});
    expect(await read(path.join(lib, 'skills/s/SKILL.md'))).toBe(skill('s'));
    expect(await read(path.join(lib, 'instructions/p.AGENTS.md'))).toBe('x');
    for (const e of await listLibrary(lib)) {
      expect(stateOf(e, await scanTarget(t, le)), e.name).toBe('same');
      await install(e, t, le);
    }
    expect((await get('skill', 's')).enabled).toBe('off');
    expect((await get('instructions', 'AGENTS.md')).enabled).toBe('off');
  });

  it('matches globs like the setting does', () => {
    expect(globMatch('**/CLAUDE.md', '/a/b/CLAUDE.md')).toBe(true);
    expect(globMatch('/a/*/CLAUDE.md', '/a/b/c/CLAUDE.md')).toBe(false);
    expect(globMatch('/a/{b,c}/**', '/a/c/x/y.md')).toBe(true);
    expect(globMatch('/a\\[1\\]/x.md', '/a[1]/x.md')).toBe(true);
  });
});

describe('what is used and what is superseded', () => {
  it('Claude Code: AGENTS.md gives way to CLAUDE.md, a personal skill wins, a project subagent wins', async () => {
    await put(p('CLAUDE.md'), 'x'); await put(p('AGENTS.md'), 'x'); await put(p('.claude/rules/py.md'), '---\npaths: ["**/*.py"]\n---\n');
    await put(p('.claude/skills/s/SKILL.md'), skill('s')); await put(path.join(home, '.claude/skills/s/SKILL.md'), skill('s'));
    await put(p('.claude/commands/s.md'), 'x'); await put(p('.claude/skills/m/SKILL.md'), skill('m', 'disable-model-invocation: true\n'));
    for (const d of [root, home]) await put(path.join(d, '.claude/agents/a.md'), '---\nname: a\n---\n');
    expect(await states('claude-code')).toEqual({
      'CLAUDE.md': 'used', 'AGENTS.md': 'superseded', '.claude/rules/py.md': 'used', '~.claude/skills/s/SKILL.md': 'used', '.claude/skills/s/SKILL.md': 'superseded',
      '.claude/skills/m/SKILL.md': 'used', '.claude/commands/s.md': 'superseded', '.claude/agents/a.md': 'used', '~.claude/agents/a.md': 'superseded',
    });
    const c = await ctx('claude-code');
    expect(c['AGENTS.md'].reason).toBe('CLAUDE.md wins');
    expect(c['.claude/skills/s/SKILL.md'].reason).toBe('user copy wins');
    expect(c['~.claude/agents/a.md'].reason).toBe('project copy wins');
    expect(c['.claude/commands/s.md'].reason).toBe('skill wins');
    expect(Object.keys(c).slice(0, 2)).toEqual(['CLAUDE.md', 'AGENTS.md']);
    expect(c['.claude/rules/py.md']).toMatchObject({ section: 'later', how: 'for **/*.py' });
    expect(c['.claude/skills/m/SKILL.md'].how).toBe('only when you type /m');
    expect(renderContext(Object.values(c), 'Claude Code', root)).toContain('not used: ');
    await turnOff(await get('instructions', 'CLAUDE.md'), 'file', env);
    expect(await states('claude-code')).toMatchObject({ 'CLAUDE.md.off': 'off', 'AGENTS.md': 'used' });
  });

  it('a skill that is off in Claude Code stays on in Cursor and lets the other copy through', async () => {
    await put(p('.claude/skills/s/SKILL.md'), skill('s')); await put(path.join(home, '.claude/skills/s/SKILL.md'), skill('s'));
    await turnOff(await get('skill', 's'), 'setting', env);
    const cursor = await ctx('cursor');
    expect(cursor['.claude/skills/s/SKILL.md'].state).toBe('used');
    const notes = await annotateContext(Object.values(cursor));
    expect(notes[0].warnings[0]).toMatch(/do not say which one wins/);
    // skillOverrides goes by name, so in this project it covers the personal skill too.
    expect(await states('claude-code')).toEqual({ '.claude/skills/s/SKILL.md': 'off', '~.claude/skills/s/SKILL.md': 'off' });
  });

  it('other tools', async () => {
    for (const f of ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', '.rules', '.roorules', '.roo/rules/a.md', '.agents/rules/bad.md']) await put(p(f), 'x');
    await put(p('.gemini/skills/s/SKILL.md'), skill('s')); await put(p('.agents/skills/s/SKILL.md'), skill('s'));
    expect(await states('codex')).toMatchObject({ 'AGENTS.md': 'superseded', 'AGENTS.override.md': 'used' });
    expect(await states('zed')).toMatchObject({ '.rules': 'used', 'AGENTS.md': 'superseded', 'CLAUDE.md': 'superseded' });
    expect(await states('roo')).toMatchObject({ '.roorules': 'superseded', 'AGENTS.md': 'used', '.roo/rules/a.md': 'used' });
    expect(await states('opencode')).toMatchObject({ 'CLAUDE.md': 'superseded', 'AGENTS.md': 'used' });
    expect(await states('gemini')).toMatchObject({ '.agents/skills/s/SKILL.md': 'used', '.gemini/skills/s/SKILL.md': 'superseded' });
    expect(await states('antigravity')).toMatchObject({ '.agents/rules/bad.md': 'superseded' });
  });
});
