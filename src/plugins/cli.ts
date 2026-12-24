import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { InstallScope } from './plugins';

/* Installing, updating and removing go through Claude Code's own `claude plugin` command, so its checks and records stay right. */

/** An id that is safe to pass on: it cannot be read as an option or as anything but a name. */
export const PLUGIN_ID = /^\w[\w.-]*@\w[\w.-]*$/;

/** Full path of the `claude` program, or undefined. Never looks in the current folder, which may be an untrusted repo. */
export async function findClaude(chosen: string | undefined, home: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const win = process.platform === 'win32';
  const exe = win ? 'claude.exe' : 'claude';
  // An editor started from the dock often lacks the shell's PATH, so the usual install folders are tried too.
  const usual = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin')])];
  const dirs = [...(env.PATH ?? env.Path ?? '').split(path.delimiter), ...usual].filter((d) => path.isAbsolute(d));
  for (const f of chosen ? [chosen] : dirs.map((d) => path.join(d, exe))) {
    try { if ((await fs.stat(f)).isFile()) { await fs.access(f, fs.constants.X_OK); return f; } } catch { /* try the next one */ }
  }
  return undefined;
}

export type Run = (args: string[], cwd: string) => Promise<string>;

/** Runs `claude` without a shell and without a terminal, so it never waits for an answer. */
export const runner = (bin: string): Run => (args, cwd) => new Promise((resolve, reject) => {
  const child = execFile(bin, args, { cwd, timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (!err) { resolve(stdout); return; }
    const lines = `${stdout}\n${stderr}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    reject(new Error(lines.filter((l) => /fail|error|abort|refus|not |×|✘/i.test(l)).pop()?.replace(/^.*?[×✘]\s*/, '') ?? lines.pop() ?? err.message));
  });
  child.stdin?.end();
});

const check = (id: string) => { if (!PLUGIN_ID.test(id)) throw new Error(`"${id}" is not a plugin name that AICockpit can pass on. Use /plugin in Claude Code.`); return id; };

export const installArgs = (id: string, scope: InstallScope) => ['plugin', 'install', check(id), '--scope', scope];
export const updateArgs = (id: string, scope: InstallScope) => ['plugin', 'update', check(id), '--scope', scope];
export const uninstallArgs = (id: string, scope: InstallScope) => ['plugin', 'uninstall', check(id), '--scope', scope];
export function marketplaceArgs(source: string): string[] {
  const s = source.trim();
  if (!s || s.startsWith('-') || /[\s\0]/.test(s)) throw new Error('that is not a marketplace address. Use owner/repo, a git URL or a folder.');
  return ['plugin', 'marketplace', 'add', s];
}

export interface Available { id: string; name: string; from: string; description?: string; installs: number }
export async function available(run: Run, cwd: string): Promise<Available[]> {
  const v = JSON.parse(await run(['plugin', 'list', '--available', '--json'], cwd));
  return (Array.isArray(v?.available) ? v.available : []).filter((a: any) => PLUGIN_ID.test(String(a?.pluginId)))
    .map((a: any) => ({ id: a.pluginId, name: String(a.name), from: String(a.marketplaceName), description: typeof a.description === 'string' ? a.description : undefined, installs: Number(a.installCount) || 0 }))
    .sort((a: Available, b: Available) => b.installs - a.installs || a.name.localeCompare(b.name));
}
