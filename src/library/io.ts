import { createHash, randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { applyEdits, modify } from 'jsonc-parser';
import { listDir, parseJsonTolerant } from '../core/fsutil';

export const MAX_ITEM_BYTES = 50_000_000;
const KEEP_BACKUPS = 200;

/** Files that must never travel between projects with a skill: local secrets, dependencies and OS litter. */
function skipName(name: string): boolean {
  if (['node_modules', '.git', '.DS_Store', '__pycache__', '.venv'].includes(name)) return true;
  return /^\.env($|\.)/.test(name) && !/\.(example|sample|template)$/.test(name);
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

/** Relative paths of the files in a folder. Links that lead outside the folder are left out, so a repo cannot pull in private files. */
export async function folderFiles(dir: string): Promise<{ files: string[]; bytes: number }> {
  const base = await fs.realpath(dir);
  const files: string[] = [];
  let bytes = 0;
  async function rec(rel: string, depth: number) {
    if (depth > 12) return;
    for (const e of await listDir(path.join(base, rel))) {
      if (skipName(e.name)) continue;
      const r = path.join(rel, e.name);
      let st;
      if (e.isSymbolicLink()) {
        const real = await fs.realpath(path.join(base, r)).catch(() => undefined);
        if (!real || !inside(real, base)) continue;
      }
      try { st = await fs.stat(path.join(base, r)); } catch { continue; }
      if (st.isDirectory()) { if (!e.isSymbolicLink()) await rec(r, depth + 1); } else if (st.isFile()) { files.push(r); bytes += st.size; }
    }
  }
  await rec('', 0);
  return { files: files.sort(), bytes };
}

function normalised(buf: Buffer): Buffer | string {
  return buf.includes(0) ? buf : buf.toString('utf8').replace(/\r\n/g, '\n');
}
export const hashText = (s: string) => createHash('sha256').update(s).digest('hex');

/** Content hash of a file or folder, blind to line endings (git may change them on checkout). */
export async function hashPath(p: string): Promise<string> {
  const h = createHash('sha256');
  if ((await fs.stat(p)).isFile()) return h.update(normalised(await fs.readFile(p))).digest('hex');
  const { files, bytes } = await folderFiles(p);
  if (bytes > MAX_ITEM_BYTES) return `too-big:${bytes}`;
  for (const f of files) {
    // A skill that is turned off (SKILL.md.off) still has the same content.
    h.update(`\0${(f === 'SKILL.md.off' ? 'SKILL.md' : f).split(path.sep).join('/')}\0`);
    h.update(normalised(await fs.readFile(path.join(p, f))));
  }
  return h.digest('hex');
}

/** Copies a file or folder to `dest` through a temporary sibling, so nobody sees a half-written item. Fails if `dest` exists. */
export async function copyItem(src: string, dest: string): Promise<void> {
  if (await lexists(dest)) throw new Error(`${dest} already exists`);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.aicockpit-tmp-${randomBytes(6).toString('hex')}`);
  try {
    if ((await fs.stat(src)).isFile()) await fs.copyFile(src, tmp);
    else {
      await fs.mkdir(tmp);
      for (const f of (await folderFiles(src)).files) {
        await fs.mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
        await fs.copyFile(path.join(src, f), path.join(tmp, f));
      }
    }
    await fs.rename(tmp, dest);
  } catch (e) {
    await fs.rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

export async function lexists(p: string): Promise<boolean> {
  try { await fs.lstat(p); return true; } catch { return false; }
}

/** Copies `p` into the private backup folder. Returns the backup path, or undefined if there was nothing to back up. */
export async function backupItem(p: string, backupDir: string): Promise<string | undefined> {
  if (!(await lexists(p))) return undefined;
  await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
  const dest = path.join(backupDir, `${Date.now()}-${randomBytes(3).toString('hex')}-${path.basename(p)}`);
  await fs.cp(p, dest, { recursive: true, verbatimSymlinks: true });
  if ((await fs.lstat(dest)).isFile()) await fs.chmod(dest, 0o600);
  const all = (await fs.readdir(backupDir)).filter((n) => /^\d{13}-/.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) await fs.rm(path.join(backupDir, old), { recursive: true, force: true });
  return dest;
}

/** Backs up the text of a config that is about to be edited. The edit goes through a link, so the backup does too. */
export async function backupConfig(file: string, backupDir: string): Promise<void> {
  await backupItem(await fs.realpath(file).catch(() => file), backupDir);
}

/** Removes an item after backing it up. A link is only unlinked; what it points to stays. */
export async function removeItem(p: string, backupDir: string): Promise<void> {
  await backupItem(p, backupDir);
  if ((await fs.lstat(p)).isSymbolicLink()) await fs.unlink(p);
  else await fs.rm(p, { recursive: true, force: true });
}

export async function writeAtomic(file: string, text: string, mode?: number): Promise<void> {
  let real = file;
  try { real = await fs.realpath(file); } catch { await fs.mkdir(path.dirname(file), { recursive: true }); }
  const keep = mode ?? (await fs.stat(real).then((s) => s.mode & 0o777, () => undefined));
  const tmp = `${real}.aicockpit-tmp-${randomBytes(6).toString('hex')}`;
  try {
    await fs.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx', mode: keep });
    await fs.rename(tmp, real);
  } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
}

/**
 * Small, format-preserving edit of a JSON file. `edit` gets the parsed value and returns the paths to
 * set (`undefined` removes a key). Refuses a file that does not parse, rather than guess.
 */
export async function editJson(file: string, backupDir: string, edit: (value: any) => { path: (string | number)[]; value: unknown }[], newFileMode?: number): Promise<void> {
  let text = '';
  let isNew = false;
  try { text = await fs.readFile(file, 'utf8'); } catch (e: any) { if (e.code !== 'ENOENT') throw e; isNew = true; }
  if (!text.trim()) text = '{}';
  const parsed = parseJsonTolerant(text);
  if (parsed.error || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    throw new Error(`${file} is not valid JSON, so it was left alone. Fix it and try again.`);
  }
  const changes = edit(parsed.value);
  if (!changes.length) return;
  await backupConfig(file, backupDir);
  for (const c of changes) text = applyEdits(text, modify(text, c.path, c.value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  await writeAtomic(file, text.endsWith('\n') ? text : text + '\n', isNew ? newFileMode : undefined);
}
