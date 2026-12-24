import * as path from 'path';
import type { AgentItem, ScanContext, ToolAdapter } from '../core/types';
import { exists, findNamed, makeFileItem, parseFrontmatter, parseJsonTolerant, readText } from '../core/fsutil';
import { scanMarkdownDir, scanMcpFile, scanSkillsDir } from './shared';

const T = 'claude-code' as const;

async function instructionItem(file: string, scope: AgentItem['scope'], root?: string) {
  if (!(await exists(file))) return [];
  return [await makeFileItem({ tool: T, kind: 'instructions', scope, file, name: path.basename(file), workspaceRoot: root, alsoReadBy: [] })];
}

async function settingsItems(file: string, scope: AgentItem['scope'], root: string | undefined): Promise<AgentItem[]> {
  const text = await readText(file);
  if (text === undefined) return [];
  const { value, error } = parseJsonTolerant(text);
  const out = [await makeFileItem({
    tool: T, kind: 'settings', scope, file, name: path.basename(file), workspaceRoot: root,
    problems: error ? [error] : [],
    meta: { keys: value && typeof value === 'object' ? Object.keys(value) : [] },
  })];
  const hooks = value?.hooks;
  if (hooks && typeof hooks === 'object') {
    for (const [event, groups] of Object.entries<any>(hooks)) {
      const n = Array.isArray(groups) ? groups.reduce((a, g) => a + (g?.hooks?.length ?? 0), 0) : 0;
      out.push(await makeFileItem({ tool: T, kind: 'hook', scope, file, name: event, workspaceRoot: root, description: `${n} hook command(s)`, meta: { event } }));
    }
  }
  return out;
}

export const claudeCodeAdapter: ToolAdapter = {
  tool: T,

  async scanGlobal(ctx: ScanContext) {
    const d = ctx.claudeDir;
    const out: AgentItem[] = [];
    out.push(...await instructionItem(path.join(d, 'CLAUDE.md'), 'user'));
    out.push(...await scanMarkdownDir(path.join(d, 'rules'), ['.md'], T, 'rule', 'user', undefined));
    out.push(...await scanSkillsDir(path.join(d, 'skills'), T, 'user', undefined, ['cursor', 'opencode', 'amp']));
    out.push(...await scanMarkdownDir(path.join(d, 'agents'), ['.md'], T, 'agent', 'user', undefined));
    out.push(...await scanMarkdownDir(path.join(d, 'commands'), ['.md'], T, 'command', 'user', undefined));
    out.push(...await scanMarkdownDir(path.join(d, 'output-styles'), ['.md'], T, 'output-style', 'user', undefined));
    out.push(...await settingsItems(path.join(d, 'settings.json'), 'user', undefined));
    // user-scope MCP servers live in ~/.claude.json (app state; read only).
    const cfg = path.join(ctx.claudeDir === path.join(ctx.home, '.claude') ? ctx.home : ctx.claudeDir, '.claude.json');
    out.push(...await scanMcpFile(cfg, T, 'user', undefined, ctx));
    return out;
  },

  async scanWorkspace(root: string, ctx: ScanContext) {
    const out: AgentItem[] = [];
    const c = path.join(root, '.claude');
    out.push(...await instructionItem(path.join(root, 'CLAUDE.md'), 'project', root));
    out.push(...await instructionItem(path.join(c, 'CLAUDE.md'), 'project', root));
    out.push(...await instructionItem(path.join(root, 'CLAUDE.local.md'), 'local', root));
    out.push(...await scanMarkdownDir(path.join(c, 'rules'), ['.md'], T, 'rule', 'project', root));
    out.push(...await scanSkillsDir(path.join(c, 'skills'), T, 'project', root, ['cursor', 'copilot', 'cline', 'opencode', 'amp']));
    out.push(...await scanMarkdownDir(path.join(c, 'agents'), ['.md'], T, 'agent', 'project', root));
    out.push(...await scanMarkdownDir(path.join(c, 'commands'), ['.md'], T, 'command', 'project', root));
    out.push(...await scanMarkdownDir(path.join(c, 'output-styles'), ['.md'], T, 'output-style', 'project', root));
    out.push(...await settingsItems(path.join(c, 'settings.json'), 'project', root));
    out.push(...await settingsItems(path.join(c, 'settings.local.json'), 'local', root));
    out.push(...await scanMcpFile(path.join(root, '.mcp.json'), T, 'project', root, ctx));
    // local-scope MCP servers: ~/.claude.json projects["<root>"].mcpServers
    const cfgPath = path.join(ctx.claudeDir === path.join(ctx.home, '.claude') ? ctx.home : ctx.claudeDir, '.claude.json');
    out.push(...await scanMcpFile(cfgPath, T, 'local', root, ctx, (j) => j?.projects?.[root]?.mcpServers));
    // nested CLAUDE.md and nested skills
    const nested = await findNamed(root, ['CLAUDE.md', 'CLAUDE.local.md'], ctx);
    for (const f of nested) {
      if (path.dirname(f) === root) continue;
      out.push(...await instructionItem(f, 'nested', root));
    }
    return out;
  },
};
export { parseFrontmatter };
