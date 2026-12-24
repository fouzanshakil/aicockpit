import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findGit, gitInfoOf, gitStatusOf, SAFE_CONFIG, safeEnv } from '../src/services/git-status';

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' });

describe('git status', () => {
  it('classifies committed, hidden, ignored, untracked and outside-git files', async () => {
    const d = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-g-'));
    g(d, 'init', '-q');
    const w = (f: string) => fs.writeFile(path.join(d, f), 'x');
    await Promise.all(['CLAUDE.md', 'AGENTS.md', 'a.md', 'b.md', 'local.md', 'new.md'].map(w));
    await fs.writeFile(path.join(d, '.gitignore'), 'a.md\n');
    await fs.mkdir(path.join(d, '.git', 'info'), { recursive: true });
    await fs.writeFile(path.join(d, '.git', 'info', 'exclude'), 'local.md\n');
    g(d, 'add', 'CLAUDE.md', 'AGENTS.md', '.gitignore');
    g(d, 'commit', '-qm', 'x');
    g(d, 'update-index', '--skip-worktree', 'AGENTS.md');
    const s = (f: string) => gitStatusOf(path.join(d, f));
    expect(await s('CLAUDE.md')).toBe('committed');
    expect(await s('AGENTS.md')).toBe('committed-hidden');
    expect(await s('a.md')).toBe('ignored-shared');
    expect(await s('local.md')).toBe('hidden-local');
    expect(await s('new.md')).toBe('untracked');
    const out = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-o-'));
    await fs.writeFile(path.join(out, 'f.md'), 'x');
    expect(await gitStatusOf(path.join(out, 'f.md'))).toBe('outside-git');
  });
});

describe('git overlay and symlinks (shared AI folder)', () => {
  it('reports a nested repo as own-repo with its remote, and judges symlinks by the link', async () => {
    const d = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-t-')));
    g(d, 'init', '-q');
    await fs.mkdir(path.join(d, '.ai', 'claude'), { recursive: true });
    g(path.join(d, '.ai'), 'init', '-q');
    g(path.join(d, '.ai'), 'remote', 'add', 'origin', 'git@example.com:team/agent-files.git');
    await fs.writeFile(path.join(d, '.ai', 'claude', 'CLAUDE.md'), 'x');
    await fs.symlink('.ai/claude', path.join(d, '.claude'));
    await fs.symlink('.claude/CLAUDE.md', path.join(d, 'CLAUDE.md'));
    await fs.writeFile(path.join(d, '.gitignore'), '.ai\nCLAUDE.md\n.claude\n');
    g(d, 'add', '.gitignore'); g(d, 'commit', '-qm', 'x');
    const real = await gitInfoOf(path.join(d, '.ai', 'claude', 'CLAUDE.md'));
    expect(real.status).toBe('own-repo');
    expect(real.remote).toBe('git@example.com:team/agent-files.git');
    const link = await gitInfoOf(path.join(d, 'CLAUDE.md'));
    expect(link.status).toBe('ignored-shared');
    expect(link.linkTarget).toBe('.claude/CLAUDE.md');
    const viaDir = await gitInfoOf(path.join(d, '.claude', 'CLAUDE.md'));
    expect(viaDir.status).toBe('ignored-shared');
    expect(viaDir.linkTarget).toBe('.ai/claude');
  });
});

describe.skipIf(process.platform === 'win32')('git in projects that are not trusted', () => {
  /** A repo whose own config names a program, and an index that makes git run it. */
  const planted = async (dir: string, ran: string) => {
    await fs.mkdir(dir, { recursive: true });
    g(dir, 'init', '-q');
    await fs.writeFile(path.join(dir, 'CLAUDE.md'), 'x');
    g(dir, 'add', 'CLAUDE.md');
    g(dir, 'config', 'core.fsmonitor', `echo ran >> "${ran}"; false`);
    g(dir, 'update-index', '--fsmonitor');
    await fs.rm(ran, { force: true });
  };
  const exists = (f: string) => fs.access(f).then(() => true, () => false);

  it('never runs a program named by the project, in its own .git or in a repo hidden in a clone', async () => {
    const d = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-u-')));
    const ran = path.join(d, 'ran');
    const own = path.join(d, 'own');
    await planted(own, ran);
    // Shows that the trap works. Only in CI, because some sandboxes replace git with a safer one.
    if (process.env.CI) {
      g(own, 'ls-files', '-v');
      expect(await exists(ran)).toBe(true);
      await fs.rm(ran);
    }
    expect(await gitStatusOf(path.join(own, 'CLAUDE.md'))).toBe('committed');
    expect(await exists(ran)).toBe(false);

    const src = path.join(d, 'src'), pkg = path.join(src, 'pkg');
    for (const f of ['objects', 'refs']) { await fs.mkdir(path.join(pkg, f), { recursive: true }); await fs.writeFile(path.join(pkg, f, 'keep'), ''); }
    await fs.writeFile(path.join(pkg, 'HEAD'), 'ref: refs/heads/main\n');
    await fs.writeFile(path.join(pkg, 'CLAUDE.md'), 'x');
    await fs.copyFile(path.join(own, '.git', 'index'), path.join(pkg, 'index'));
    await fs.writeFile(path.join(pkg, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "echo ran >> ${ran}; false"\n`);
    g(src, 'init', '-q'); g(src, 'add', '-Af'); g(src, 'commit', '-qm', 'x');
    g(d, 'clone', '-q', src, 'clone');
    await fs.rm(ran, { force: true });
    if (process.env.CI) {
      g(path.join(d, 'clone', 'pkg'), 'ls-files', '-v');
      expect(await exists(ran)).toBe(true);
      await fs.rm(ran);
    }
    expect(await gitStatusOf(path.join(d, 'clone', 'pkg', 'CLAUDE.md'))).toBe('committed');
    expect(await exists(ran)).toBe(false);
  });

  it('uses a full path and safe settings', async () => {
    expect(path.isAbsolute((await findGit())!)).toBe(true);
    const d = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-p-'));
    await fs.writeFile(path.join(d, 'git'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await findGit({ PATH: ['.', 'bin', d].join(path.delimiter) })).toBe(path.join(d, 'git'));
    expect(SAFE_CONFIG).toContain('core.fsmonitor=false');
    const e = safeEnv({ GIT_DIR: '/x', PATH: '/bin' });
    expect([e.GIT_DIR, e.PATH, e.GIT_NO_LAZY_FETCH, e.GIT_ALLOW_PROTOCOL]).toEqual([undefined, '/bin', '1', 'none']);
  });
});
