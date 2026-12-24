import { describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createItem, validName } from '../src/services/templates';
import { defaultContext, scanAll } from '../src/services/scanner';

describe('templates', () => {
  it('creates items that the scanner finds without problems, and never overwrites', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-'));
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-h-'));
    for (const k of ['skill', 'agent', 'command', 'cursor-rule'] as const) await createItem(k, root, 'demo');
    const items = await scanAll([root], defaultContext({ home, claudeDir: path.join(home, '.claude') }));
    for (const kind of ['skill', 'agent', 'command', 'rule']) {
      const it = items.find((i) => i.kind === kind && i.name === 'demo');
      expect(it, kind).toBeTruthy();
      expect(it!.problems).toEqual([]);
    }
    await expect(createItem('skill', root, 'demo')).rejects.toThrow();
  });
  it('rejects unsafe names', () => {
    expect(validName('../x')).toBe(false);
    expect(validName('ok-name')).toBe(true);
  });
});
