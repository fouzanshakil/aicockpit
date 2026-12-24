import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { defaultContext, scanAll } from '../src/services/scanner';
import { effectiveContext, renderContext } from '../src/services/effective-context';

const home = path.resolve(__dirname, 'fixtures/home');
const proj = path.resolve(__dirname, 'fixtures/proj');

describe('effective context', async () => {
  const items = await scanAll([proj], defaultContext({ home, claudeDir: path.join(home, '.claude') }));
  it('orders Claude Code files user -> project -> nested', () => {
    const e = effectiveContext(items, proj, 'claude-code');
    const paths = e.map((x) => x.item.path);
    expect(paths[0]).toBe(path.join(home, '.claude', 'CLAUDE.md'));
    expect(paths.indexOf(path.join(proj, 'CLAUDE.md'))).toBeLessThan(paths.indexOf(path.join(proj, 'sub', 'CLAUDE.md')));
    expect(e.map((x) => x.order).filter(Boolean)).toEqual(e.filter((x) => x.order).map((_, i) => i + 1));
  });
  it('lists Cursor always rules before conditional ones and includes AGENTS.md', () => {
    const e = effectiveContext(items, proj, 'cursor');
    const names = e.map((x) => x.item.name);
    expect(names.indexOf('always')).toBeLessThan(names.indexOf('ts'));
    expect(names).toContain('AGENTS.md');
    expect(renderContext(e, 'Cursor', proj)).toContain('1. ');
  });
});

import { alwaysLoadedBytes, annotateContext, type ContextEntry } from '../src/services/effective-context';
import type { AgentItem } from '../src/core/types';
describe('context warnings', () => {
  const mk = (p: string, size: number, section: ContextEntry['section'], order: number): ContextEntry => ({
    order, how: '', section, state: 'used',
    item: { id: p, tool: 'claude-code', alsoReadBy: [], kind: 'instructions', scope: 'project', name: p, path: p, enabled: 'on', meta: {}, sizeBytes: size, modified: 0, problems: [] } as AgentItem,
  });
  it('flags large files and the same file loaded twice through a link', async () => {
    const entries = [mk('/p/CLAUDE.md', 100, 'start', 1), mk('/p/.claude/CLAUDE.md', 100, 'start', 2), mk('/p/big.md', 50_000, 'later', 3)];
    const real = async (p: string) => (p === '/p/CLAUDE.md' ? '/p/.claude/CLAUDE.md' : p);
    const notes = await annotateContext(entries, real);
    expect(notes[0].warnings).toEqual([]);
    expect(notes[1].warnings[0]).toMatch(/same file as #1/);
    expect(notes[2].warnings[0]).toMatch(/large file/);
    expect(alwaysLoadedBytes(entries)).toBe(200);
  });
});
