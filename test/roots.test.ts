import { afterAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { discoverProjects, expandHome, mergeRoots } from '../src/services/roots';

describe('discoverProjects', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aicockpit-roots-'));
  const mk = async (rel: string, file?: string) => {
    await fs.mkdir(path.join(tmp, rel), { recursive: true });
    if (file) await fs.writeFile(path.join(tmp, rel, file), '');
  };
  await mk('home/.claude');                         // home holds global files; not a project
  await mk('home/Projects/app-a/.git');             // git repo
  await mk('home/Projects/app-a/packages/inner', 'CLAUDE.md'); // inside a project: not listed separately
  await mk('home/Projects/client/app-b', 'AGENTS.md'); // two levels down
  await mk('home/Projects/notes');                  // no marker
  await mk('home/Projects/node_modules/pkg/.git');  // skipped folder
  await mk('home/.hidden/app-c', 'CLAUDE.md');      // hidden folder: skipped
  await mk('home/Projects/a/b/c/deep', 'CLAUDE.md');  // too deep for depth 3 from home
  await fs.symlink(path.join(tmp, 'home/Projects'), path.join(tmp, 'home/Projects/loop'), 'dir').catch(() => {});
  afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

  const home = path.join(tmp, 'home');
  const find = async (roots: string[], maxDepth: number, limit?: number) => (await discoverProjects(roots, { maxDepth, home, limit })).projects.map((p) => p.root);
  const found = await find([home], 3);
  const rel = found.map((f) => path.relative(home, f).split(path.sep).join('/')).sort();

  it('finds folders with markers and stops at each project', () => {
    expect(rel).toEqual(['Projects/app-a', 'Projects/client/app-b']);
  });
  it('honours the depth limit and the total limit', async () => {
    const deeper = await find([home], 5);
    expect(deeper.some((f) => f.endsWith('deep'))).toBe(true);
    expect(await find([home], 5, 1)).toHaveLength(1);
    expect((await discoverProjects([home], { maxDepth: 5, home, limit: 1 })).truncated).toBe(true);
    expect((await discoverProjects([home], { maxDepth: 5, home })).truncated).toBe(false);
  });
  it('treats a chosen root that is itself a project as one project', async () => {
    const app = path.join(home, 'Projects/app-a');
    expect(await find([app], 3)).toEqual([app]);
  });
  it('still finds the git repos inside a folder that only has agent files', async () => {
    await mk('work', 'CLAUDE.md');
    await mk('work/repo/.git');
    await mk('work/plain', 'AGENTS.md'); // belongs to work
    const work = path.join(tmp, 'work');
    expect(await find([work], 3)).toEqual([work, path.join(work, 'repo')]);
  });
});

describe('roots helpers', () => {
  it('expands ~', () => {
    expect(expandHome('~', '/h')).toBe('/h');
    expect(expandHome('~/Projects', '/h')).toBe(path.join('/h', 'Projects'));
  });
  it('keeps chosen projects first and leaves plain folders inside them alone', () => {
    const r = (p: string) => path.resolve(p);
    const merged = mergeRoots([r('/w/app')], [
      { root: r('/w/app'), git: true }, { root: r('/w/app/docs'), git: false }, { root: r('/w/app/vendored'), git: true }, { root: r('/w'), git: false }, { root: r('/x/other'), git: true },
    ]);
    expect(merged).toEqual(['/w/app', '/w/app/vendored', '/w', '/x/other'].map(r));
  });
});
