import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { defaultContext, scanAll } from '../src/services/scanner';
import { healthIssues } from '../src/services/health';
import type { AgentItem } from '../src/core/types';

const home = path.resolve(__dirname, 'fixtures/home');
const proj = path.resolve(__dirname, 'fixtures/proj');

describe('health', () => {
  it('surfaces per-file problems from the fixtures', async () => {
    const items = await scanAll([proj], defaultContext({ home, claudeDir: path.join(home, '.claude') }));
    const msgs = healthIssues(items).map((i) => i.message).join('\n');
    expect(msgs).toMatch(/does not match/);
    expect(msgs).toMatch(/\.mdc/);
  });
  it('flags duplicates and oversized instruction files', () => {
    const mk = (p: string, over: Partial<AgentItem> = {}): AgentItem => ({ id: p, tool: 'claude-code', alsoReadBy: [], kind: 'skill', scope: 'project', name: 'dup', path: p, workspaceRoot: '/w', enabled: 'on', meta: {}, sizeBytes: 10, modified: 0, problems: [], ...over });
    const issues = healthIssues([mk('/a'), mk('/b'), mk('/c', { kind: 'instructions', name: 'CLAUDE.md', sizeBytes: 90_000 })]);
    expect(issues.some((i) => /Duplicate skill/.test(i.message))).toBe(true);
    expect(issues.some((i) => /Large instructions/.test(i.message))).toBe(true);
  });
});
