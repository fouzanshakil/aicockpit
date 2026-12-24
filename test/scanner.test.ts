import { describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultContext, scanAll } from '../src/services/scanner';

const home = path.resolve(__dirname, 'fixtures/home');
const proj = path.resolve(__dirname, 'fixtures/proj');
const ctx = defaultContext({ home, claudeDir: path.join(home, '.claude') });

describe('scanner', async () => {
  const items = await scanAll([proj], ctx);
  const find = (kind: string, name: string) => items.find((i) => i.kind === kind && i.name === name);

  it('finds Claude user and project items', () => {
    expect(find('instructions', 'CLAUDE.md')).toBeTruthy();
    expect(find('skill', 'good')?.scope).toBe('user');
    expect(find('agent', 'reviewer')).toBeTruthy();
    expect(items.some((i) => i.path.endsWith('sub/CLAUDE.md') && i.scope === 'nested')).toBe(true);
  });
  it('parses JSON with comments and trailing commas, extracting hooks', () => {
    expect(find('hook', 'PreToolUse')).toBeTruthy();
    expect(find('settings', 'settings.json')?.problems).toEqual([]);
  });
  it('flags skill name/folder mismatch', () => {
    expect(find('skill', 'other')?.problems[0]).toMatch(/does not match/);
  });
  it('classifies Cursor rules and flags .md', () => {
    expect(find('rule', 'ts')?.meta.ruleType).toBe('auto-attached');
    expect(find('rule', 'always')?.meta.ruleType).toBe('always');
    expect(find('rule', 'wrong')?.problems[0]).toMatch(/\.mdc/);
  });
  it('masks MCP secrets and marks AGENTS.md as shared', () => {
    expect(JSON.stringify(find('mcp-server', 'fs')?.meta)).not.toContain('fake-not-real');
    expect(JSON.stringify(find('mcp-server', 'remote')?.meta)).not.toContain('fake');
    expect(find('instructions', 'AGENTS.md')?.alsoReadBy).toContain('claude-code');
  });
});

import { Store, GLOBAL } from '../src/core/store';
describe('store grouping', async () => {
  const store = new Store();
  const sub = path.join(proj, 'sub');
  const bare = path.resolve(__dirname, 'fixtures/bare');
  store.set(await scanAll([proj, bare], ctx), [proj, bare]);
  it('groups items by project', () => {
    expect(store.byProjectKind(proj, 'rule').length).toBeGreaterThan(0);
    expect(store.byProjectKind(GLOBAL, 'skill').length).toBeGreaterThan(0);
  });
  it('puts open projects first and keeps found ones without agent files apart', () => {
    expect(store.projects(new Set(), new Set())).toEqual({ shown: [proj], empty: [bare] });
    expect(store.projects(new Set(), new Set([bare]))).toEqual({ shown: [bare, proj], empty: [] });
    expect(store.projects(new Set([proj]), new Set([bare])).shown).toEqual([proj, bare]);
  });
  it('lists a file of a project inside another project once, under the inner one', async () => {
    const both = new Store();
    both.set(await scanAll([proj, sub], ctx), [proj, sub]);
    const at = (list: { path: string }[]) => list.filter((i) => i.path === path.join(sub, 'CLAUDE.md')).length;
    expect([at(both.byProject(proj)), at(both.byProject(sub)), at(both.listed()), at(both.all())]).toEqual([0, 1, 1, 2]);
  });
  it('keeps servers with the same name in different projects apart', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aicockpit-scan-'));
    const server = { mcpServers: { docs: { command: 'x' } } };
    await fs.writeFile(path.join(tmp, '.claude.json'), JSON.stringify({ projects: { [proj]: server, [sub]: server } }));
    const items = await scanAll([proj, sub], defaultContext({ home: tmp, claudeDir: path.join(tmp, '.claude') }));
    expect(items.filter((i) => i.name === 'docs').map((i) => i.workspaceRoot).sort()).toEqual([proj, sub]);
    await fs.rm(tmp, { recursive: true });
  });
});
