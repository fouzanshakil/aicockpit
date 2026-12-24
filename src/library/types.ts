import type { Tool } from '../core/types';
import type { ToolFolderKind } from '../core/tools';

export type FileKind = 'skill' | 'agent' | 'command' | 'rule' | 'output-style' | 'cursor-rule' | ToolFolderKind;
export type LibraryKind = FileKind | 'instructions' | 'mcp-server' | 'hook';

export const LIBRARY_KINDS: LibraryKind[] = [
  'instructions', 'skill', 'mcp-server', 'agent', 'command', 'rule', 'hook', 'output-style', 'cursor-rule', 'copilot-rule', 'copilot-agent', 'copilot-prompt',
  'windsurf-rule', 'cline-rule', 'roo-rule', 'kiro-rule', 'antigravity-rule', 'junie-rule', 'continue-rule',
];
export const LIBRARY_LABEL: Record<LibraryKind, string> = {
  instructions: 'Instruction Files', skill: 'Skills', 'mcp-server': 'MCP Servers', agent: 'Claude Agents', command: 'Claude Commands', rule: 'Claude Rules',
  hook: 'Claude Hooks', 'output-style': 'Output Styles', 'cursor-rule': 'Cursor Rules', 'copilot-rule': 'Copilot Instructions', 'copilot-agent': 'Copilot Agents', 'copilot-prompt': 'Copilot Prompts',
  'windsurf-rule': 'Windsurf / Devin Rules', 'cline-rule': 'Cline Rules', 'roo-rule': 'Roo Rules', 'kiro-rule': 'Kiro Steering', 'antigravity-rule': 'Antigravity Rules',
  'junie-rule': 'Junie Rules', 'continue-rule': 'Continue Rules',
};

/** Where library items can be used: a project folder, or the user level (`root` undefined), which applies to every project. */
export interface Target {
  root?: string;
  /** Short unique name, used to name the project's instruction files in the library. Defaults to the folder name. */
  label?: string;
}

export interface LibraryEnv {
  home: string;
  /** Claude config dir; honours CLAUDE_CONFIG_DIR. */
  claudeDir: string;
  /** Private folder for copies of everything that gets replaced or removed. Never inside a project. */
  backupDir: string;
  /** The tools the user works with; decides where new skills go. */
  tools: Tool[];
}

export interface LibraryEntry {
  kind: LibraryKind;
  name: string;
  /** The file or folder in the library. */
  path: string;
  /** The file to open in an editor. */
  file: string;
  hash: string;
  description?: string;
  problems: string[];
}

/** One copy of something found in a project or at the user level. */
export interface Installed {
  kind: LibraryKind;
  name: string;
  path: string;
  hash: string;
  /** Set when the copy must not be collected; says why. */
  skip?: string;
  /** For MCP servers: the id of the config it was found in (see core/tools.ts). */
  place?: string;
  /** Where it is, in short, when that is worth showing. */
  where?: string;
  /** Turned off in its project by the ".off" file name (see services/switches.ts). */
  off?: boolean;
  /** For instruction files: which file it is (see core/tools.ts). */
  tag?: string;
}

export type State = 'absent' | 'same' | 'differs';
export const keyOf = (e: { kind: LibraryKind; name: string }) => `${e.kind}:${e.name}`;
