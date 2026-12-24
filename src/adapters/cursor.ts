import * as path from 'path';
import type { AgentItem, ScanContext, ToolAdapter } from '../core/types';
import { asStringList, exists, findNamed, listDir, makeFileItem, parseFrontmatter, parseJsonTolerant, readText, walkFiles } from '../core/fsutil';
import { AGENTS_READERS } from '../core/tools';
import { scanMcpFile, scanSkillsDir } from './shared';

const T = 'cursor' as const;

async function ruleItems(dir: string, scope: AgentItem['scope'], root: string | undefined) {
  const out: AgentItem[] = [];
  for (const file of await walkFiles(dir, ['.mdc', '.md'])) {
    const rel = path.relative(dir, file);
    const text = (await readText(file)) ?? '';
    const fm = parseFrontmatter(text);
    const problems: string[] = fm.error ? [fm.error] : [];
    const isMdc = file.endsWith('.mdc');
    if (!isMdc) problems.push('Ignored by Cursor: rules must be .mdc, not .md');
    const alwaysApply = fm.data.alwaysApply === true;
    const globs = asStringList(fm.data.globs);
    const hasDesc = !!fm.data.description;
    let ruleType = 'manual';
    if (alwaysApply) ruleType = 'always';
    else if (globs?.length) ruleType = 'auto-attached';
    else if (hasDesc) ruleType = 'agent-requested';
    out.push(await makeFileItem({
      tool: T, kind: 'rule', scope, file, name: rel.replace(/\.[^.]+$/, ''), workspaceRoot: root,
      description: fm.data.description ? String(fm.data.description) : undefined,
      enabled: !isMdc ? 'off' : alwaysApply ? 'on' : 'conditional',
      condition: { globs, alwaysApply },
      meta: { ruleType, frontmatter: fm.data }, problems,
    }));
  }
  return out;
}

async function hooksItem(file: string, scope: AgentItem['scope'], root: string | undefined): Promise<AgentItem[]> {
  const text = await readText(file);
  if (text === undefined) return [];
  const { value, error } = parseJsonTolerant(text);
  const events = value?.hooks && typeof value.hooks === 'object' ? Object.keys(value.hooks) : [];
  const out: AgentItem[] = [];
  for (const ev of events) {
    out.push(await makeFileItem({ tool: T, kind: 'hook', scope, file, name: ev, workspaceRoot: root, meta: { event: ev }, problems: error ? [error] : [] }));
  }
  if (!events.length) out.push(await makeFileItem({ tool: T, kind: 'hook', scope, file, name: path.basename(file), workspaceRoot: root, problems: error ? [error] : [] }));
  return out;
}

export const cursorAdapter: ToolAdapter = {
  tool: T,

  async scanGlobal(ctx: ScanContext) {
    const d = path.join(ctx.home, '.cursor');
    const out: AgentItem[] = [];
    out.push(...await scanMcpFile(path.join(d, 'mcp.json'), T, 'user', undefined, ctx));
    out.push(...await hooksItem(path.join(d, 'hooks.json'), 'user', undefined));
    out.push(...await scanSkillsDir(path.join(d, 'skills'), T, 'user', undefined, []));
    // Cursor also reads ~/.claude/skills and ~/.codex/skills; those are listed once under Claude Code with alsoReadBy.
    out.push(...await ruleItems(path.join(d, 'rules'), 'user', undefined));
    return out;
  },

  async scanWorkspace(root: string, ctx: ScanContext) {
    const out: AgentItem[] = [];
    const c = path.join(root, '.cursor');
    out.push(...await ruleItems(path.join(c, 'rules'), 'project', root));
    if (await exists(path.join(root, '.cursorrules'))) {
      out.push(await makeFileItem({ tool: T, kind: 'rule', scope: 'project', file: path.join(root, '.cursorrules'), name: '.cursorrules (legacy)', workspaceRoot: root, alsoReadBy: ['cline'], meta: { legacy: true } }));
    }
    out.push(...await scanMcpFile(path.join(c, 'mcp.json'), T, 'project', root, ctx));
    out.push(...await hooksItem(path.join(c, 'hooks.json'), 'project', root));
    out.push(...await scanSkillsDir(path.join(c, 'skills'), T, 'project', root, []));
    // AGENTS.md: read by most tools, and by Claude Code when no CLAUDE.md exists.
    for (const f of await findNamed(root, ['AGENTS.md'], ctx)) {
      out.push(await makeFileItem({
        tool: 'shared', kind: 'instructions', scope: path.dirname(f) === root ? 'project' : 'nested', file: f,
        name: path.relative(root, f), workspaceRoot: root, alsoReadBy: AGENTS_READERS,
      }));
    }
    return out;
  },
};
export { listDir };
