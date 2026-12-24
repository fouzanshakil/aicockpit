import * as os from 'os';
import * as path from 'path';
import type { AgentItem, ScanContext, ToolAdapter } from '../core/types';
import { claudeCodeAdapter } from '../adapters/claude-code';
import { cursorAdapter } from '../adapters/cursor';
import { pluginItems, readPlugins, type PluginSet } from '../plugins/plugins';
import { applySettings, scanOff } from './switches';
import { otherToolsAdapter } from '../adapters/other-tools';

export const adapters: ToolAdapter[] = [claudeCodeAdapter, cursorAdapter, otherToolsAdapter];

export function defaultContext(over: Partial<ScanContext> = {}): ScanContext {
  const home = over.home ?? os.homedir();
  return {
    home,
    claudeDir: over.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'),
    maxDepth: over.maxDepth ?? 4,
    maskSecrets: over.maskSecrets ?? true,
    managedDir: over.managedDir,
  };
}

export async function scanAll(workspaceRoots: string[], ctx: ScanContext = defaultContext(), plugins?: PluginSet): Promise<AgentItem[]> {
  ctx = { ...ctx, walks: new Map() };
  const jobs: Promise<AgentItem[]>[] = [];
  for (const a of adapters) {
    jobs.push(a.scanGlobal(ctx).catch(() => []));
    for (const r of workspaceRoots) jobs.push(a.scanWorkspace(r, ctx).catch(() => []));
  }
  for (const r of [undefined, ...workspaceRoots]) jobs.push(scanOff(r, ctx).catch(() => []));
  jobs.push((async () => pluginItems(plugins ?? await readPlugins(workspaceRoots, ctx), workspaceRoots, ctx))().catch(() => []));
  const seen = new Map<string, AgentItem>();
  for (const items of await Promise.all(jobs)) for (const i of items) seen.set(`${i.id}|${i.workspaceRoot ?? ''}`, i);
  const items = [...seen.values()];
  await applySettings(items, workspaceRoots, ctx).catch(() => undefined);
  return items;
}
