import { beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { setMcpjsonServerApproval, setSkillOverride } from '../src/services/writer';

let root: string, file: string, backups: string;
beforeEach(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-'));
  root = path.join(tmp, 'project');
  backups = path.join(tmp, 'backups');
  file = path.join(root, '.claude', 'settings.local.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
});
const json = async () => JSON.parse(await fs.readFile(file, 'utf8'));

describe('writer', () => {
  it('sets a skill state, keeps comments and other keys, and backs up outside the project', async () => {
    const orig = '{\n  // keep me\n  "model": "x",\n}\n';
    await fs.writeFile(file, orig);
    await setSkillOverride(root, 'foo', 'off', backups);
    const after = await fs.readFile(file, 'utf8');
    expect(after).toContain('// keep me');
    expect(after).toContain('"model": "x"');
    expect(after).toMatch(/"skillOverrides"[\s\S]*"foo": "off"/);
    const [saved] = await fs.readdir(backups);
    expect(await fs.readFile(path.join(backups, saved), 'utf8')).toBe(orig);
    expect(await fs.readdir(path.dirname(file))).toEqual(['settings.local.json']);
  });
  it('creates the settings file when missing, and removes the state for "on"', async () => {
    await setSkillOverride(root, 'foo', 'name-only', backups);
    expect((await json()).skillOverrides.foo).toBe('name-only');
    await setSkillOverride(root, 'foo', 'on', backups);
    expect((await json()).skillOverrides).toEqual({});
  });
  it('leaves a settings file that does not parse alone', async () => {
    const broken = '{"a": 1, "b": {broken';
    await fs.writeFile(file, broken);
    await expect(setSkillOverride(root, 'foo', 'off', backups)).rejects.toThrow(/not valid JSON/);
    await expect(setMcpjsonServerApproval(root, 's', true, backups)).rejects.toThrow(/not valid JSON/);
    expect(await fs.readFile(file, 'utf8')).toBe(broken);
  });
  it('moves an MCP server between enabled and disabled lists', async () => {
    await setMcpjsonServerApproval(root, 's1', false, backups);
    await setMcpjsonServerApproval(root, 's1', true, backups);
    expect(await json()).toEqual({ enabledMcpjsonServers: ['s1'], disabledMcpjsonServers: [] });
  });
});
