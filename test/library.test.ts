import { beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearIgnored, collect, createInLibrary, deleteFromLibrary, importLibrary, install, listLibrary, promote, scanTarget, stateOf, uninstall, copiesOf } from '../src/library/library';
import { editJson } from '../src/library/io';
import type { LibraryEnv, LibraryEntry, LibraryKind, Target } from '../src/library/types';

let tmp: string, env: LibraryEnv, lib: string, a: Target, b: Target;
const user: Target = {};
const secrets: Record<string, Record<string, string>> = {};
const keep = async (n: string, s: Record<string, string>) => { secrets[n] = s; };
const put = async (f: string, text: string) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, text); };
const read = (f: string) => fs.readFile(f, 'utf8');
const has = (f: string) => fs.lstat(f).then(() => true, () => false);
const run = async (...ts: Target[]) => collect(await Promise.all(ts.map(async (target) => ({ target, installed: await scanTarget(target, env) }))), lib, env, keep);
const entry = async (kind: LibraryKind, name?: string): Promise<LibraryEntry> => {
  const e = (await listLibrary(lib)).find((x) => x.kind === kind && (!name || x.name === name));
  if (!e) throw new Error(`no ${kind} ${name}`);
  return e;
};
const state = async (e: LibraryEntry, t: Target) => stateOf(e, await scanTarget(t, env));
const skill = (n: string, body = 'x') => `---\nname: ${n}\ndescription: d\n---\n${body}\n`;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-lib-')));
  const home = path.join(tmp, 'home');
  env = { home, claudeDir: path.join(home, '.claude'), backupDir: path.join(tmp, 'backups'), tools: ['claude-code'] };
  lib = path.join(tmp, 'lib');
  a = { root: path.join(tmp, 'a') };
  b = { root: path.join(tmp, 'b') };
  for (const d of [home, a.root!, b.root!]) await fs.mkdir(d, { recursive: true });
  for (const k of Object.keys(secrets)) delete secrets[k];
});

describe('library files', () => {
  it('collects from projects and the user level, then adds to and removes from another project', async () => {
    await put(path.join(a.root!, '.claude/skills/deploy/SKILL.md'), skill('deploy'));
    await put(path.join(a.root!, '.claude/skills/deploy/scripts/go.sh'), 'echo hi');
    await fs.chmod(path.join(a.root!, '.claude/skills/deploy/scripts/go.sh'), 0o755);
    await put(path.join(a.root!, '.claude/skills/deploy/.env'), 'KEY=1');
    await put(path.join(a.root!, '.claude/agents/team/rev.md'), 'agent');
    await put(path.join(a.root!, '.cursor/rules/ts.mdc'), 'rule');
    await put(path.join(env.claudeDir, 'commands/ship.md'), 'ship');
    const r = await run(user, a);
    expect(r.added.map((i) => `${i.kind}:${i.name}`).sort()).toEqual(['agent:team/rev', 'command:ship', 'cursor-rule:ts', 'skill:deploy']);
    expect((await run(user, a)).added).toEqual([]);
    expect(await has(path.join(lib, 'skills/deploy/.env'))).toBe(false);

    const e = await entry('skill');
    expect([await state(e, a), await state(e, b)]).toEqual(['same', 'absent']);
    await install(e, b, env);
    expect(await state(e, b)).toBe('same');
    expect((await fs.stat(path.join(b.root!, '.claude/skills/deploy/scripts/go.sh'))).mode & 0o100).toBeTruthy();
    await install(await entry('agent'), b, env);
    expect(await read(path.join(b.root!, '.claude/agents/team/rev.md'))).toBe('agent');
    await install(e, user, env);
    expect(await has(path.join(env.claudeDir, 'skills/deploy/SKILL.md'))).toBe(true);
    await uninstall(e, b, env);
    expect(await state(e, b)).toBe('absent');
    expect(await has(path.join(lib, 'skills/deploy/SKILL.md'))).toBe(true);
    expect((await fs.readdir(env.backupDir)).length).toBe(1);
    await expect(install(await entry('cursor-rule'), user, env)).rejects.toThrow(/projects/);
  });

  it('never overwrites a library item; the user settles a difference either way', async () => {
    await put(path.join(a.root!, '.claude/skills/s/SKILL.md'), skill('s', 'one'));
    await put(path.join(b.root!, '.claude/skills/s/SKILL.md'), skill('s', 'two'));
    await run(a, b);
    let e = await entry('skill');
    expect([await state(e, a), await state(e, b)]).toEqual(['same', 'differs']);
    await promote(e, copiesOf(e, await scanTarget(b, env))[0], b, lib, env, keep);
    e = await entry('skill');
    expect([await state(e, a), await state(e, b)]).toEqual(['differs', 'same']);
    await install(e, a, env);
    expect(await read(path.join(a.root!, '.claude/skills/s/SKILL.md'))).toContain('two');
    expect((await listLibrary(lib)).length).toBe(1);
  });

  it('does not re-collect what the user deleted, until asked', async () => {
    await put(path.join(a.root!, '.claude/agents/x.md'), 'x');
    await run(a);
    await deleteFromLibrary(await entry('agent'), lib, env);
    expect((await run(a)).added).toEqual([]);
    await clearIgnored(lib);
    expect((await run(a)).added.length).toBe(1);
  });

  it('ignores line endings when comparing', async () => {
    await put(path.join(a.root!, '.claude/agents/x.md'), 'x\ny\n');
    await put(path.join(b.root!, '.claude/agents/x.md'), 'x\r\ny\r\n');
    await run(a);
    expect(await state(await entry('agent'), b)).toBe('same');
  });

  it('does not follow links out of a skill, unlinks linked skills, and leaves linked folders alone', async () => {
    await put(path.join(tmp, 'private.txt'), 'private');
    const s = path.join(a.root!, '.claude/skills/s');
    await put(path.join(s, 'SKILL.md'), skill('s'));
    await fs.symlink(path.join(tmp, 'private.txt'), path.join(s, 'leak.txt'));
    await run(a);
    expect(await has(path.join(lib, 'skills/s/leak.txt'))).toBe(false);
    const e = await entry('skill');

    await fs.mkdir(path.join(b.root!, '.claude/skills'), { recursive: true });
    await fs.symlink(s, path.join(b.root!, '.claude/skills/s'));
    await expect(install(e, b, env)).rejects.toThrow(/link/);
    await uninstall(e, b, env);
    expect(await has(path.join(s, 'SKILL.md'))).toBe(true);

    const c = { root: path.join(tmp, 'c') };
    await fs.mkdir(path.join(c.root, '.claude'), { recursive: true });
    await fs.symlink(path.join(a.root!, '.claude/skills'), path.join(c.root, '.claude/skills'));
    await expect(uninstall(e, c, env)).rejects.toThrow(/outside this project/);
    expect(await has(path.join(s, 'SKILL.md'))).toBe(true);
  });

  it('never copies what a project links to outside itself', async () => {
    const key = path.join(env.home, '.ssh/id_test');
    await put(key, 'private');
    await put(path.join(env.home, 'notes/diary.md'), 'private');
    const p = (f: string) => path.join(a.root!, f);
    await put(p('docs/shared.md'), 'inside');
    await fs.mkdir(p('.claude/agents'), { recursive: true });
    await fs.symlink(key, p('CLAUDE.md'));
    await fs.symlink(key, p('.claude/agents/helper.md'));
    await fs.symlink(path.join(env.home, 'notes'), p('.claude/rules'));
    await fs.symlink(p('docs/shared.md'), p('AGENTS.md'));
    await put(path.join(env.home, 'other.json'), JSON.stringify({ mcpServers: { x: { command: 'x' } } }));
    await fs.symlink(path.join(env.home, 'other.json'), p('.mcp.json'));
    const r = await run(a);
    expect(r.added.map((i) => i.name)).toEqual(['a.AGENTS']);
    expect(r.skipped.map((s) => `${s.item.kind}:${s.item.name}`).sort()).toEqual(['agent:helper', 'instructions:a.CLAUDE', 'mcp-server:x', 'rule:diary']);
    await expect(promote(await entry('instructions'), r.skipped[0].item, a, lib, env, keep)).rejects.toThrow(/outside its project/);
    // The user's own links, as in a dotfiles setup, still work.
    await fs.mkdir(path.join(env.claudeDir, 'agents'), { recursive: true });
    await fs.symlink(path.join(env.home, 'notes/diary.md'), path.join(env.claudeDir, 'agents/mine.md'));
    expect((await run(user)).added.map((i) => i.name)).toEqual(['mine']);
  });

  it('backs up the text of a linked settings file, not the link', async () => {
    const real = path.join(tmp, 'dotfiles/settings.json');
    await put(real, '{"model":"original"}');
    await fs.mkdir(env.claudeDir, { recursive: true });
    await fs.symlink(real, path.join(env.claudeDir, 'settings.json'));
    await editJson(path.join(env.claudeDir, 'settings.json'), env.backupDir, () => [{ path: ['model'], value: 'new' }]);
    const [b1] = await fs.readdir(env.backupDir);
    expect((await fs.lstat(path.join(env.backupDir, b1))).isSymbolicLink()).toBe(false);
    expect(await read(path.join(env.backupDir, b1))).toBe('{"model":"original"}');
    expect(JSON.parse(await read(real)).model).toBe('new');
    expect((await fs.lstat(path.join(env.claudeDir, 'settings.json'))).isSymbolicLink()).toBe(true);
  });

  it('creates from templates without overwriting, and copies a library to a new folder', async () => {
    await createInLibrary('skill', 'fresh', lib);
    await createInLibrary('mcp-server', 'srv', lib);
    await expect(createInLibrary('skill', 'fresh', lib)).rejects.toThrow();
    await expect(createInLibrary('skill', '../x', lib)).rejects.toThrow();
    expect(await importLibrary(lib, path.join(tmp, 'lib2'))).toBe(2);
    expect((await listLibrary(path.join(tmp, 'lib2'))).map((e) => e.name)).toEqual(['fresh', 'srv']);
  });
});

describe('library MCP servers', () => {
  const KEY = 'ghp_abcdefghijklmnop1234';
  const server = { command: 'npx', args: ['-y', 'gh-mcp'], env: { GH_TOKEN: KEY, LOG: 'debug' } };
  const j = async (f: string) => JSON.parse(await read(f));

  it('keeps keys out of the library and out of project files', async () => {
    await put(path.join(a.root!, '.mcp.json'), JSON.stringify({ mcpServers: { gh: server } }));
    await run(a);
    const e = await entry('mcp-server');
    expect(await read(e.path)).not.toContain(KEY);
    expect(secrets.gh).toEqual({ GH_TOKEN: KEY });
    expect(await state(e, a)).toBe('same');

    const r = await install(e, b, env, { places: ['claude-shared', 'claude-private', 'cursor'], values: secrets.gh });
    expect(r.needs).toEqual(['GH_TOKEN']);
    expect((await j(path.join(b.root!, '.mcp.json'))).mcpServers.gh.env).toEqual({ GH_TOKEN: '${GH_TOKEN}', LOG: 'debug' });
    expect((await j(path.join(b.root!, '.cursor/mcp.json'))).mcpServers.gh.env.GH_TOKEN).toBe('${env:GH_TOKEN}');
    const cj = path.join(env.home, '.claude.json');
    expect((await j(cj)).projects[b.root!].mcpServers.gh.env.GH_TOKEN).toBe(KEY);
    expect((await fs.stat(cj)).mode & 0o777).toBe(0o600);
    expect(await state(e, b)).toBe('same');
    await uninstall(e, b, env);
    expect(await state(e, b)).toBe('absent');
  });

  it('says which project a key came from', async () => {
    const at: (string | undefined)[] = [];
    await put(path.join(a.root!, '.mcp.json'), JSON.stringify({ mcpServers: { gh: server } }));
    await collect([{ target: a, installed: await scanTarget(a, env) }], lib, env, async (_n, _s, root) => { at.push(root); });
    expect(at).toEqual([a.root]);
  });

  it('writes user-level servers to ~/.claude.json, keeping the rest of the file', async () => {
    const cj = path.join(env.home, '.claude.json');
    await put(cj, '{\n  "numStartups": 3,\n  "projects": {"/x": {"mcpServers": {}}}\n}\n');
    await put(path.join(a.root!, '.mcp.json'), JSON.stringify({ mcpServers: { gh: server } }));
    await run(a);
    const e = await entry('mcp-server');
    expect((await install(e, user, env, { values: secrets.gh })).needs).toEqual([]);
    const v = await j(cj);
    expect([v.numStartups, v.projects['/x'], v.mcpServers.gh.env.GH_TOKEN]).toEqual([3, { mcpServers: {} }, KEY]);
    await uninstall(e, user, env);
    expect((await j(cj)).mcpServers).toEqual({});
  });

  it('refuses to touch a broken config', async () => {
    await put(path.join(a.root!, '.mcp.json'), JSON.stringify({ mcpServers: { gh: server } }));
    await run(a);
    await put(path.join(b.root!, '.mcp.json'), '{"mcpServers": {');
    await expect(install(await entry('mcp-server'), b, env)).rejects.toThrow(/not valid JSON/);
    expect(await read(path.join(b.root!, '.mcp.json'))).toBe('{"mcpServers": {');
  });
});

describe('library hooks', () => {
  it('moves a hook and its script between a project and the user level', async () => {
    const settings = path.join(a.root!, '.claude/settings.json');
    await put(path.join(a.root!, '.claude/hooks/fmt.sh'), 'fmt');
    await put(settings, JSON.stringify({ model: 'x', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/fmt.sh' }] }] } }));
    await run(a);
    const e = await entry('hook');
    expect(e.name).toMatch(/^PostToolUse-fmt-/);
    expect(await state(e, a)).toBe('same');
    await install(e, user, env);
    const u = JSON.parse(await read(path.join(env.claudeDir, 'settings.json')));
    expect(u.hooks.PostToolUse[0].hooks[0].command).toBe(`"${env.claudeDir}"/hooks/fmt.sh`);
    expect(await read(path.join(env.claudeDir, 'hooks/fmt.sh'))).toBe('fmt');
    expect(await state(e, user)).toBe('same');
    expect((await run(user, a)).added).toEqual([]);
    await install(e, b, env);
    expect(await state(e, b)).toBe('same');
    await uninstall(e, a, env);
    expect(JSON.parse(await read(settings))).toEqual({ model: 'x', hooks: {} });
  });
  it('does not collect a hook with a key in it', async () => {
    await put(path.join(a.root!, '.claude/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'curl -H "Authorization: Bearer abcdefgh12345" https://x' }] }] } }));
    const r = await run(a);
    expect([r.added.length, r.skipped.length]).toEqual([0, 1]);
  });
});

describe('library instruction files', () => {
  const f = (t: Target, n: string) => path.join(t.root!, n);
  it('names them after their project, shares equal ones, and writes them to the chosen files', async () => {
    await put(f(a, 'CLAUDE.md'), '# A');
    await put(f(b, 'CLAUDE.md'), '# B');
    await put(f(b, 'AGENTS.md'), '# A');
    await put(path.join(env.claudeDir, 'CLAUDE.md'), '# me');
    expect((await run(user, a, b)).added.map((i) => i.name)).toEqual(['user.CLAUDE', 'a.CLAUDE', 'b.CLAUDE']);
    const e = await entry('instructions', 'a.CLAUDE');
    expect([await state(e, a), await state(e, b), await state(e, user)]).toEqual(['same', 'same', 'absent']);

    const c: Target = { root: path.join(tmp, 'c') };
    await fs.mkdir(c.root!);
    await install(e, c, env, { places: ['AGENTS', 'GEMINI', 'copilot-instructions'] });
    for (const n of ['AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md']) expect(await read(f(c, n))).toBe('# A');
    await install(e, b, env, { places: ['CLAUDE'] });
    expect(await read(f(b, 'CLAUDE.md'))).toBe('# A');
    await uninstall(e, c, env);
    expect(await state(e, c)).toBe('absent');
  });
  it('shows an edit in the original project as different, and saves it back on request', async () => {
    await put(f(a, 'CLAUDE.md'), '# A');
    await run(a);
    await put(f(a, 'CLAUDE.md'), '# A2');
    expect((await run(a)).added).toEqual([]);
    const e = await entry('instructions');
    const inst = await scanTarget(a, env);
    expect(stateOf(e, inst)).toBe('differs');
    await promote(e, copiesOf(e, inst)[0], a, lib, env, keep);
    expect(await read((await entry('instructions')).path)).toBe('# A2');
  });
});

describe('library and other tools', () => {
  it('puts a skill where every chosen tool looks', async () => {
    await put(path.join(a.root!, '.gemini/skills/s/SKILL.md'), skill('s'));
    await run(a);
    env.tools = ['claude-code', 'cursor', 'codex', 'gemini', 'windsurf', 'zed'];
    await install(await entry('skill'), b, env);
    expect((await scanTarget(b, env)).map((i) => path.relative(b.root!, i.path))).toEqual(['.claude/skills/s', '.agents/skills/s']);
  });
  it('keeps each tool\'s rules, using the folder a project already has', async () => {
    await put(path.join(a.root!, '.devin/rules/r.md'), 'r');
    await put(path.join(a.root!, '.clinerules/c.md'), 'c');
    await put(path.join(a.root!, '.clinerules/workflows/w.md'), 'w');
    await put(path.join(a.root!, '.github/instructions/py.instructions.md'), 'p');
    expect((await run(a)).added.map((i) => `${i.kind}:${i.name}`).sort()).toEqual(['cline-rule:c', 'copilot-rule:py', 'windsurf-rule:r']);
    await fs.mkdir(path.join(b.root!, '.windsurf'));
    await put(path.join(b.root!, '.clinerules'), 'old file');
    await install(await entry('windsurf-rule'), b, env);
    await install(await entry('cline-rule'), b, env);
    await install(await entry('copilot-rule'), b, env);
    for (const p of ['.windsurf/rules/r.md', '.cline/rules/c.md', '.github/instructions/py.instructions.md']) expect(await has(path.join(b.root!, p))).toBe(true);
  });
  it('edits Codex TOML in place, keeping comments and other servers', async () => {
    const file = path.join(a.root!, '.codex/config.toml');
    const orig = '# mine\nmodel = "x"\n\n[mcp_servers.one]\ncommand = "one" # keep\n\n[mcp_servers.one.env]\nK = "v"\n\n[profiles.p]\nmodel = "y"\n';
    await put(file, orig);
    await put(path.join(b.root!, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { 'my srv': { command: 'npx', env: { API_KEY: 'abcd1234' } } } }));
    await run(b);
    const e = await entry('mcp-server');
    await install(e, a, env, { places: ['codex'], values: secrets['my srv'] });
    const t = await read(file);
    expect(t.startsWith(orig)).toBe(true);
    expect(t).toContain('env_vars = [ "API_KEY" ]');
    expect(t).not.toContain('abcd1234');
    expect(await state(e, a)).toBe('same');
    await uninstall(e, a, env);
    expect(await read(file)).toBe(orig);
  });
  it('refuses to leave a key in a project file for a tool that cannot read the environment', async () => {
    await put(path.join(a.root!, '.mcp.json'), JSON.stringify({ mcpServers: { s: { command: 'x', env: { API_KEY: 'abcd1234' } } } }));
    await run(a);
    const e = await entry('mcp-server');
    await expect(install(e, b, env, { places: ['junie'], values: secrets.s })).rejects.toThrow(/All projects/);
    expect(await has(path.join(b.root!, '.junie'))).toBe(false);
    await install(e, user, env, { places: ['junie'], values: secrets.s });
    expect(await read(path.join(env.home, '.junie/mcp/mcp.json'))).toContain('abcd1234');
  });
});
