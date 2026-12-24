import * as path from 'path';
import { editJson } from '../library/io';

/* Both go through editJson: a file that does not parse is left alone, and backups go to the extension's own folder, never into the project. */

export type SkillState = 'on' | 'name-only' | 'user-invocable-only' | 'off';
const localSettings = (root: string) => path.join(root, '.claude', 'settings.local.json');

/** Claude Code skill toggle: the documented `skillOverrides` map in .claude/settings.local.json. */
export function setSkillOverride(workspaceRoot: string, skill: string, state: SkillState, backupDir: string): Promise<void> {
  return editJson(localSettings(workspaceRoot), backupDir, (v) => (state === 'on' && v.skillOverrides?.[skill] === undefined ? []
    : [{ path: ['skillOverrides', skill], value: state === 'on' ? undefined : state }]));
}

/** Claude Code .mcp.json server approval via enabled/disabledMcpjsonServers in settings.local.json. */
export function setMcpjsonServerApproval(workspaceRoot: string, server: string, enabled: boolean, backupDir: string): Promise<void> {
  const without = (l: unknown) => (Array.isArray(l) ? l.filter((s) => s !== server) : []);
  return editJson(localSettings(workspaceRoot), backupDir, (v) => [
    { path: ['enabledMcpjsonServers'], value: [...without(v.enabledMcpjsonServers), ...(enabled ? [server] : [])] },
    { path: ['disabledMcpjsonServers'], value: [...without(v.disabledMcpjsonServers), ...(enabled ? [] : [server])] },
  ]);
}
