import * as path from 'path';
import type { AgentItem, ScanContext, ToolAdapter } from '../core/types';
import { findNamed, makeFileItem, maskRecord, parseFrontmatter, parseJsonTolerant, readText, statSafe, walkFiles } from '../core/fsutil';
import { INSTRUCTION_FILES, mcpFiles, SKILL_FOLDERS, TOOL_FOLDERS, type FolderSpec } from '../core/tools';
import { sanitizeMcp } from '../library/mcp';
import { readServers } from '../library/mcp-format';
import { scanSkillsDir } from './shared';

/** Files already covered by the Claude Code and Cursor adapters. */
const covered = (tool: string, file?: string) => tool === 'claude-code' || tool === 'cursor' || file === 'AGENTS.md';

/** `on` for rules that always apply, going by the header each tool uses. */
function ruleState(fm: Record<string, unknown>): AgentItem['enabled'] {
  if (fm.alwaysApply === true || fm.trigger === 'always_on' || fm.applyTo === '**' || fm.inclusion === 'always') return 'on';
  return fm.globs || fm.paths || fm.applyTo || fm.trigger || fm.inclusion || fm.regex || fm.alwaysApply === false ? 'conditional' : 'on';
}

async function scan(root: string | undefined, ctx: ScanContext): Promise<AgentItem[]> {
  const out: AgentItem[] = [];
  const scope = root ? 'project' as const : 'user' as const;
  const at = (rel?: string) => (root && rel ? path.join(root, rel) : undefined);

  for (const f of INSTRUCTION_FILES) {
    const file = root ? at(f.project) : f.user?.(ctx);
    if (!file || covered(f.tool, f.project) || !(await statSafe(file))?.isFile()) continue;
    out.push(await makeFileItem({
      tool: f.tool, kind: 'instructions', scope: f.tag.endsWith('.local') ? 'local' : scope, file,
      name: root ? f.project! : path.basename(file), workspaceRoot: root, alsoReadBy: f.alsoReadBy,
    }));
  }
  for (const f of Object.values(TOOL_FOLDERS) as FolderSpec[]) {
    for (const dir of root ? f.project.map((d) => path.join(root, d)) : f.user.map((u) => u(ctx))) {
      for (const file of await walkFiles(dir, [f.ext])) {
        const rel = path.relative(dir, file);
        if (f.skip?.includes(rel.split(path.sep)[0]) && rel.includes(path.sep)) continue;
        const fm = parseFrontmatter((await readText(file)) ?? '');
        const problems = fm.error ? [fm.error] : [];
        if (f.tool === 'antigravity' && !['always_on', 'model_decision', 'glob', 'manual'].includes(String(fm.data.trigger))) problems.push('Ignored by Antigravity: the header needs a valid "trigger"');
        out.push(await makeFileItem({
          tool: f.tool, kind: f.kind, scope, file, name: String(fm.data.name ?? rel.slice(0, -f.ext.length)), workspaceRoot: root,
          description: fm.data.description ? String(fm.data.description) : undefined, problems,
          enabled: f.kind === 'rule' ? ruleState(fm.data) : 'on', meta: { frontmatter: fm.data },
        }));
      }
    }
  }
  for (const f of SKILL_FOLDERS) {
    const dir = root ? at(f.project) : f.user?.(ctx);
    if (dir && !covered(f.tool)) out.push(...await scanSkillsDir(dir, f.tool, scope, root, f.alsoReadBy ?? []));
  }
  for (const f of mcpFiles(root, ctx)) {
    if (covered(f.tool)) continue;
    for (const [name, cfg] of Object.entries(await readServers(f))) {
      // Shown text comes from the cleaned config, so a key in an argument or URL is not displayed.
      const c = ctx.maskSecrets ? sanitizeMcp(name, cfg).config : cfg;
      out.push(await makeFileItem({
        tool: f.tool, kind: 'mcp-server', scope, file: f.file, name, workspaceRoot: root,
        description: c.url ? `remote: ${c.url}` : [c.command, ...(c.args ?? [])].join(' '), enabled: cfg.disabled === true ? 'off' : 'unknown',
        meta: {
          transport: c.url ? 'remote' : 'stdio', command: c.command, url: c.url,
          env: ctx.maskSecrets ? maskRecord(c.env) : c.env, headers: ctx.maskSecrets ? maskRecord(c.headers) : c.headers,
        },
      }));
    }
    const text = f.file.endsWith('.json') ? await readText(f.file) : undefined;
    const error = text ? parseJsonTolerant(text).error : undefined;
    if (error) out.push(await makeFileItem({ tool: f.tool, kind: 'mcp-server', scope, file: f.file, name: path.basename(f.file), workspaceRoot: root, problems: [error] }));
  }
  if (root) {
    for (const file of await findNamed(root, ['GEMINI.md'], ctx)) {
      if (path.dirname(file) !== root) out.push(await makeFileItem({ tool: 'gemini', kind: 'instructions', scope: 'nested', file, name: path.relative(root, file), workspaceRoot: root }));
    }
  }
  return out;
}

/** Every tool in core/tools.ts except Claude Code and Cursor, which have their own adapters. */
export const otherToolsAdapter: ToolAdapter = {
  tool: 'shared',
  scanGlobal: (ctx) => scan(undefined, ctx),
  scanWorkspace: (root, ctx) => scan(root, ctx),
};
