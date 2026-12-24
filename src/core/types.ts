export type Tool =
  /** Files that no single tool owns, such as AGENTS.md. */
  | 'shared'
  | 'claude-code' | 'cursor' | 'copilot' | 'codex' | 'gemini' | 'antigravity' | 'windsurf' | 'cline'
  | 'roo' | 'kiro' | 'junie' | 'zed' | 'opencode' | 'continue' | 'amp';
export type Kind =
  | 'instructions' | 'rule' | 'skill' | 'agent' | 'command'
  | 'mcp-server' | 'hook' | 'settings' | 'plugin' | 'output-style';
export type Scope = 'managed' | 'user' | 'project' | 'local' | 'nested' | 'plugin';

export interface AgentItem {
  id: string;
  tool: Tool;
  alsoReadBy: Tool[];
  kind: Kind;
  scope: Scope;
  name: string;
  description?: string;
  path: string;
  workspaceRoot?: string;
  enabled: 'on' | 'off' | 'conditional' | 'unknown';
  condition?: { globs?: string[]; paths?: string[]; alwaysApply?: boolean };
  meta: Record<string, unknown>;
  sizeBytes: number;
  modified: number;
  problems: string[];
}

export interface ScanContext {
  home: string;
  /** Claude config dir; honours CLAUDE_CONFIG_DIR. */
  claudeDir: string;
  maxDepth: number;
  maskSecrets: boolean;
  /** Folder walks shared by everything that reads the same project during one scan. */
  walks?: Map<string, Promise<string[]>>;
  /** Folder of the organization's managed Claude settings; the system folder when not set. */
  managedDir?: string;
}

export interface ToolAdapter {
  tool: Tool;
  /** Items that live in the user's home (global). */
  scanGlobal(ctx: ScanContext): Promise<AgentItem[]>;
  /** Items that live inside a workspace folder. */
  scanWorkspace(root: string, ctx: ScanContext): Promise<AgentItem[]>;
}
