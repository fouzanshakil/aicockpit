import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { AgentItem } from '../core/types';

export type GitStatus = 'own-repo' | 'committed' | 'committed-hidden' | 'ignored-shared' | 'hidden-local' | 'untracked' | 'outside-git';

export const GIT_LABEL: Record<GitStatus, string> = {
  'own-repo': 'own repo (nested, not a submodule)',
  committed: 'committed',
  'committed-hidden': 'committed, changes hidden',
  'ignored-shared': 'ignored (.gitignore)',
  'hidden-local': 'hidden (local only)',
  untracked: 'untracked',
  'outside-git': 'outside git',
};

/**
 * A repo's own config can name programs for git to run, and a clone can hide a second, bare repo in a subfolder.
 * Projects are listed without being trusted, so none of that may take effect. These win over the repo's config.
 */
export const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit'];

/** No downloads (a partial clone could start one, through a command it chooses), no writes, and no repo picked by the editor's own environment. */
export function safeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete out[k];
  return out;
}

/** Full path of git, or undefined. Windows would otherwise look in the project folder first, where a repo can put its own git.exe. */
export async function findGit(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const win = process.platform === 'win32';
  const usual = win ? [path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd')] : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];
  for (const d of [...(env.PATH ?? env.Path ?? '').split(path.delimiter), ...usual]) {
    if (!path.isAbsolute(d)) continue;
    const f = path.join(d, win ? 'git.exe' : 'git');
    try { if ((await fs.stat(f)).isFile()) { await fs.access(f, fs.constants.X_OK); return f; } } catch { /* try the next one */ }
  }
  return undefined;
}
let found: Promise<string | undefined> | undefined;

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  const bin = await (found ??= findGit());
  if (!bin) { found = undefined; return { code: -1, out: '' }; }
  return new Promise((resolve) => {
    execFile(bin, [...SAFE_CONFIG, ...args], { cwd, env: safeEnv(), timeout: 10_000, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : -1) : 0;
      resolve({ code, out: String(stdout ?? '') });
    });
  });
}

export interface GitInfo { status: GitStatus; linkTarget?: string; remote?: string }

/** First symlink between `top` and `file` (inclusive), or `file` itself: git tracks and ignores the link, not what is behind it. */
async function firstLink(top: string, file: string): Promise<{ at: string; target?: string }> {
  const rel = path.relative(top, file).split(path.sep);
  let cur = top;
  for (const part of rel) {
    cur = path.join(cur, part);
    try {
      if ((await fs.lstat(cur)).isSymbolicLink()) return { at: cur, target: await fs.readlink(cur) };
    } catch { break; }
  }
  return { at: file };
}

/** Classify one file. Uses only read-only git commands, never a shell. */
export async function gitInfoOf(file: string): Promise<GitInfo> {
  // Find the repo root by walking up the logical path (rev-parse would follow symlinked directories).
  let top: string | undefined;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    try { await fs.lstat(path.join(dir, '.git')); top = dir; break; } catch { /* keep walking */ }
    if (dir === path.dirname(dir)) break;
  }
  if (!top) return { status: 'outside-git' };
  const link = await firstLink(top, file);
  const target = link.target;
  const at = link.at;
  // Always from the folder that holds .git, never from a subfolder that may pose as a repo of its own.
  const cwd = top;
  // Nested repo that is not a submodule: this file lives in its own repo inside another one.
  const parent = await git(path.dirname(top), ['rev-parse', '--show-toplevel']);
  const sub = await git(top, ['rev-parse', '--show-superproject-working-tree']);
  if (parent.code === 0 && !sub.out.trim()) {
    const r = await git(top, ['remote', 'get-url', 'origin']);
    return { status: 'own-repo', linkTarget: target, remote: r.code === 0 ? r.out.trim() : undefined };
  }
  const ls = await git(cwd, ['ls-files', '-v', '--', at]);
  if (ls.out.trim()) return { status: /^[Sh]/.test(ls.out) ? 'committed-hidden' : 'committed', linkTarget: target };
  const ci = await git(cwd, ['check-ignore', '-v', '--no-index', '--', at]);
  if (ci.code === 0) {
    const source = ci.out.split('\t')[0].split(':')[0];
    const hidden = source.endsWith(path.join('info', 'exclude')) || path.basename(source) === 'exclude' || !path.resolve(cwd, source).startsWith(top);
    return { status: hidden ? 'hidden-local' : 'ignored-shared', linkTarget: target };
  }
  return { status: 'untracked', linkTarget: target };
}

export async function gitStatusOf(file: string): Promise<GitStatus> { return (await gitInfoOf(file)).status; }

/** Adds meta.git to every item (checked per file; concurrency-limited). */
export async function annotateGit(items: AgentItem[], limit = 8): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++];
      try { const gi = await gitInfoOf(it.path); it.meta.git = gi.status; if (gi.linkTarget) it.meta.linkTarget = gi.linkTarget; if (gi.remote) it.meta.gitRemote = gi.remote; } catch { it.meta.git = 'outside-git'; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
