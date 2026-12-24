import * as path from 'path';
import type { AgentItem, Kind, Scope, ScanContext, Tool } from '../core/types';
import { asStringList, exists, listDir, makeFileItem, maskRecord, parseFrontmatter, parseJsonTolerant, readText, statSafe, walkFiles } from '../core/fsutil';

/** Skills: <dir>/<name>/SKILL.md */
export async function scanSkillsDir(dir: string, tool: Tool, scope: Scope, workspaceRoot: string | undefined, alsoReadBy: Tool[]): Promise<AgentItem[]> {
  const out: AgentItem[] = [];
  for (const e of await listDir(dir)) {
    const folder = path.join(dir, e.name);
    const st = await statSafe(folder);
    if (!st?.isDirectory()) continue;
    const file = path.join(folder, 'SKILL.md');
    const text = await readText(file);
    if (text === undefined) continue;
    const fm = parseFrontmatter(text);
    const name = String(fm.data.name ?? e.name);
    const problems: string[] = [];
    if (fm.error) problems.push(fm.error);
    if (fm.data.name && fm.data.name !== e.name) problems.push(`name "${fm.data.name}" does not match folder "${e.name}"`);
    out.push(await makeFileItem({
      tool, kind: 'skill', scope, file, name, workspaceRoot, alsoReadBy, problems,
      description: fm.data.description ? String(fm.data.description) : undefined,
      enabled: fm.data['disable-model-invocation'] === true ? 'conditional' : 'on',
      condition: fm.data.paths ? { paths: asStringList(fm.data.paths) } : undefined,
      meta: { frontmatter: fm.data },
    }));
  }
  return out;
}

/** Markdown-with-frontmatter files (agents, commands, rules). */
export async function scanMarkdownDir(dir: string, exts: string[], tool: Tool, kind: Kind, scope: Scope, workspaceRoot: string | undefined, alsoReadBy: Tool[] = []): Promise<AgentItem[]> {
  const out: AgentItem[] = [];
  for (const file of await walkFiles(dir, exts)) {
    const text = (await readText(file)) ?? '';
    const fm = parseFrontmatter(text);
    const rel = path.relative(dir, file).replace(/\.[^.]+$/, '');
    const name = String(fm.data.name ?? rel);
    out.push(await makeFileItem({
      tool, kind, scope, file, name, workspaceRoot, alsoReadBy,
      description: fm.data.description ? String(fm.data.description) : undefined,
      problems: fm.error ? [fm.error] : [],
      meta: { frontmatter: fm.data },
    }));
  }
  return out;
}

/** MCP servers from a JSON file with an `mcpServers` map. */
export async function scanMcpFile(file: string, tool: Tool, scope: Scope, workspaceRoot: string | undefined, ctx: ScanContext, pick?: (json: any) => any): Promise<AgentItem[]> {
  const text = await readText(file);
  if (text === undefined) return [];
  const { value, error } = parseJsonTolerant(text);
  const servers = pick ? pick(value) : value?.mcpServers;
  const out: AgentItem[] = [];
  if (error && !servers) {
    out.push(await makeFileItem({ tool, kind: 'mcp-server', scope, file, name: path.basename(file), workspaceRoot, problems: [error] }));
    return out;
  }
  if (!servers || typeof servers !== 'object') return out;
  for (const [name, cfg] of Object.entries<any>(servers)) {
    const remote = typeof cfg?.url === 'string';
    out.push(await makeFileItem({
      tool, kind: 'mcp-server', scope, file, name, workspaceRoot,
      description: remote ? `remote: ${cfg.url}` : `${cfg?.command ?? '?'} ${(cfg?.args ?? []).join(' ')}`.trim(),
      enabled: cfg?.disabled === true ? 'off' : 'unknown',
      meta: {
        transport: remote ? 'remote' : 'stdio', command: cfg?.command, url: cfg?.url,
        env: ctx.maskSecrets ? maskRecord(cfg?.env) : cfg?.env,
        headers: ctx.maskSecrets ? maskRecord(cfg?.headers) : cfg?.headers,
      },
      problems: error ? [error] : [],
    }));
  }
  return out;
}

export { exists };
