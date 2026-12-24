import type { AgentItem } from '../core/types';

export interface HealthIssue { item: AgentItem; message: string }
export const LARGE_INSTRUCTIONS_BYTES = 40_000;

/** Cross-item checks. Per-file problems (bad frontmatter, name mismatch) already live in item.problems. */
export function healthIssues(items: AgentItem[]): HealthIssue[] {
  const out: HealthIssue[] = [];
  for (const item of items) {
    for (const p of item.problems) out.push({ item, message: p });
    if (item.kind === 'instructions' && item.sizeBytes > LARGE_INSTRUCTIONS_BYTES) {
      out.push({ item, message: `Large instructions file (${Math.round(item.sizeBytes / 1000)} KB); it uses context on every run` });
    }
  }
  // Same name and kind twice for one tool within one scope of one project is ambiguous.
  const seen = new Map<string, AgentItem>();
  for (const item of items) {
    if (item.meta.off === 'file') continue;
    if (!['skill', 'agent', 'command', 'mcp-server'].includes(item.kind)) continue;
    const key = [item.tool, item.kind, item.scope, item.workspaceRoot ?? '', item.name].join('\0');
    const first = seen.get(key);
    if (first && first.path !== item.path) out.push({ item, message: `Duplicate ${item.kind} "${item.name}" (also in ${first.path})` });
    else if (!first) seen.set(key, item);
  }
  return out;
}
