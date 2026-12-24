import { describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { skillFoldersFor } from '../src/core/tools';
import { defaultContext, scanAll } from '../src/services/scanner';
import { effectiveContext, toolsInUse } from '../src/services/effective-context';

describe('other tools', async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aic-tools-')));
  const home = path.join(tmp, 'home'), root = path.join(tmp, 'p');
  const files: Record<string, string> = {
    'AGENTS.md': 'x', 'CLAUDE.md': 'x', 'GEMINI.md': 'x', 'pkg/GEMINI.md': 'x', '.junie/AGENTS.md': 'x',
    '.github/copilot-instructions.md': 'x', '.github/instructions/a.instructions.md': '---\napplyTo: "**/*.py"\n---\nx',
    '.agents/rules/bad.md': 'x', '.agents/skills/s/SKILL.md': '---\nname: s\n---\n', '.kiro/steering/k.md': 'x', '.rules': 'x',
    '.codex/config.toml': '[mcp_servers.cx]\ncommand = "x"\nargs = ["--token", "topsecret"]\nenv = { A = "topsecret" }\n',
    '.vscode/mcp.json': '{"servers":{"vs":{"type":"http","url":"https://x"}}}',
  };
  for (const [f, t] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true }); await fs.writeFile(path.join(root, f), t); }
  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.writeFile(path.join(home, '.codex/AGENTS.md'), 'x');
  const items = await scanAll([root], defaultContext({ home, claudeDir: path.join(home, '.claude') }));

  it('lists each file once, under its tool', () => {
    const got = items.map((i) => `${i.tool} ${i.kind} ${i.scope} ${i.name}`).sort();
    expect(got).toEqual([
      'antigravity rule project bad', 'claude-code instructions project CLAUDE.md', 'codex instructions user AGENTS.md', 'codex mcp-server project cx',
      'copilot instructions project .github/copilot-instructions.md', 'copilot mcp-server project vs', 'copilot rule project a', 'gemini instructions nested pkg/GEMINI.md',
      'gemini instructions project GEMINI.md', 'junie instructions project .junie/AGENTS.md', 'kiro rule project k', 'shared instructions project AGENTS.md', 'shared skill project s', 'zed instructions project .rules',
    ]);
    expect(items.find((i) => i.name === 'bad')?.problems[0]).toMatch(/trigger/);
    expect(JSON.stringify(items)).not.toContain('topsecret');
  });
  it('works out what each tool loads', () => {
    const names = (t: any) => effectiveContext(items, root, t).filter((e) => e.order).map((e) => e.item.name);
    expect(names('claude-code')).toEqual(['CLAUDE.md']);
    expect(names('codex')).toEqual(['AGENTS.md', 'AGENTS.md']);
    expect(names('zed')).toEqual(['.rules']);
    expect(names('gemini')).toEqual(['GEMINI.md', 'pkg/GEMINI.md']);
    expect(toolsInUse(items, root)).toEqual(['claude-code', 'cursor', 'copilot', 'codex', 'gemini', 'antigravity', 'kiro', 'junie', 'zed']);
  });
  it('needs few skill folders', () => {
    const dirs = (t: any) => skillFoldersFor(t, false).map((f) => f.project);
    expect(dirs(['claude-code', 'cursor', 'copilot'])).toEqual(['.claude/skills']);
    expect(dirs(['codex', 'cursor'])).toEqual(['.agents/skills']);
    expect(dirs(['claude-code', 'codex', 'zed', 'kiro'])).toEqual(['.claude/skills', '.agents/skills']);
    expect(dirs(['continue'])).toEqual(['.claude/skills']);
  });
});
