import * as os from 'os';
import * as path from 'path';
import { IGNORED_DIRS, listDir } from '../core/fsutil';
import { TOOL_DIRS, TOOL_ROOT_FILES } from '../core/tools';

/** A folder counts as a project when it holds any of these. */
export const PROJECT_MARKERS = ['.git', ...TOOL_ROOT_FILES, ...TOOL_DIRS];

/** Folders never worth descending into when looking for projects (caches, OS folders, package stores). */
const SKIP_DIRS = new Set([...IGNORED_DIRS, 'Library', 'Applications', 'Pictures', 'Music', 'Movies', 'AppData', 'Trash', '$RECYCLE.BIN', 'snap', 'site-packages', 'miniconda3', 'anaconda3']);

/** Expands a leading `~` and resolves the path. */
export function expandHome(p: string, home = os.homedir()): string {
  const t = p.trim();
  if (t === '~') return home;
  if (t.startsWith('~/') || t.startsWith('~\\')) return path.join(home, t.slice(2));
  return path.resolve(t);
}

export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export interface DiscoverOptions {
  /** How many folder levels below each root to look for projects. */
  maxDepth: number;
  /** The home folder; it is never itself a project, because its files are the global ones. */
  home: string;
  /** Stop after this many projects in total, so a huge tree cannot stall the editor. */
  limit?: number;
}

export interface FoundProject {
  root: string;
  /** False for a folder that only has agent files, such as a notes folder with a CLAUDE.md. */
  git: boolean;
}

/**
 * Finds project folders under the chosen roots: every git repo, and every other folder with agent files
 * (CLAUDE.md, AGENTS.md, .claude, .cursor, ...). The walk does not go inside a git repo (the project scan
 * handles nested files). Inside a folder that only has agent files it still looks for git repos, so a
 * ~/Projects/CLAUDE.md does not hide the repos next to it. It skips hidden folders, caches and OS folders,
 * and does not follow symlinked folders, so a link loop cannot hang it. Nearest folders come first.
 */
export async function discoverProjects(roots: string[], opts: DiscoverOptions): Promise<{ projects: FoundProject[]; truncated: boolean }> {
  const limit = opts.limit ?? 500;
  const projects: FoundProject[] = [];
  const visited = new Set<string>();
  let level = roots.map((r) => ({ dir: path.resolve(r), gitOnly: false }));

  for (let depth = 0; level.length && depth <= opts.maxDepth; depth++) {
    const next: typeof level = [];
    // A few folders at a time: quick on a large home folder, without using up file handles.
    for (let at = 0; at < level.length; at += 32) {
      const batch = level.slice(at, at + 32).filter(({ dir }) => !visited.has(dir) && visited.add(dir));
      const lists = await Promise.all(batch.map(({ dir }) => listDir(dir)));
      for (const [k, { dir, gitOnly }] of batch.entries()) {
        const names = new Set(lists[k].map((e) => e.name));
        const git = names.has('.git');
        const project = dir !== opts.home && (git || (!gitOnly && PROJECT_MARKERS.some((m) => names.has(m))));
        if (project) {
          if (projects.length >= limit) return { projects, truncated: true };
          projects.push({ root: dir, git });
          if (git) continue;
        }
        for (const e of lists[k]) {
          if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) next.push({ dir: path.join(dir, e.name), gitOnly: gitOnly || project });
        }
      }
    }
    level = next;
  }
  return { projects, truncated: false };
}

/** Open and added projects first, then the found ones. A folder without its own git repo that is part of an open project is left to that project. */
export function mergeRoots(chosen: string[], found: FoundProject[]): string[] {
  const out = [...chosen];
  for (const { root, git } of found) if (!out.includes(root) && (git || !chosen.some((c) => isInside(root, c)))) out.push(root);
  return out;
}
