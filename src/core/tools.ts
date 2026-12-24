import * as os from 'os';
import * as path from 'path';
import type { Tool } from './types';

/*
 * Where each AI coding tool keeps its files. Locations were read from each tool's own documentation in
 * December 2026. Claude Code and Cursor have adapters of their own; the rest is driven by this table.
 * Project paths are relative to the project folder and use forward slashes.
 */
export interface Env { home: string; claudeDir: string }
type UserPath = (e: Env) => string;

export interface InstructionFile {
  /** Short name used in library file names: "<project>.<tag>.md". */
  tag: string;
  /** Tool that owns the file; 'shared' when several read it. */
  tool: Tool;
  project?: string;
  user?: UserPath;
  alsoReadBy?: Tool[];
  /** Listed, but not offered as a place to write. */
  legacy?: boolean;
}

const h = (...p: string[]): UserPath => (e) => path.join(e.home, ...p);
/** The per-user config folder: %APPDATA% on Windows, ~/.config elsewhere. */
const conf = (e: Env) => (process.platform === 'win32' ? path.join(e.home, 'AppData', 'Roaming') : path.join(e.home, '.config'));
const c = (...p: string[]): UserPath => (e) => path.join(conf(e), ...p);
export const codexHome: UserPath = (e) => (process.env.CODEX_HOME && e.home === os.homedir() ? process.env.CODEX_HOME : path.join(e.home, '.codex'));

export const AGENTS_READERS: Tool[] = ['cursor', 'claude-code', 'copilot', 'codex', 'antigravity', 'windsurf', 'cline', 'roo', 'kiro', 'junie', 'zed', 'opencode', 'amp'];
export const AGENTS_SKILL_READERS: Tool[] = ['cursor', 'copilot', 'codex', 'gemini', 'antigravity', 'windsurf', 'kiro', 'junie', 'zed', 'opencode', 'amp'];

export const INSTRUCTION_FILES: InstructionFile[] = [
  { tag: 'CLAUDE', tool: 'claude-code', project: 'CLAUDE.md', user: (e) => path.join(e.claudeDir, 'CLAUDE.md'), alsoReadBy: ['copilot'] },
  { tag: 'dot-claude.CLAUDE', tool: 'claude-code', project: '.claude/CLAUDE.md', legacy: true },
  { tag: 'CLAUDE.local', tool: 'claude-code', project: 'CLAUDE.local.md' },
  { tag: 'AGENTS', tool: 'shared', project: 'AGENTS.md', alsoReadBy: AGENTS_READERS },
  { tag: 'copilot-instructions', tool: 'copilot', project: '.github/copilot-instructions.md', user: h('.copilot', 'copilot-instructions.md') },
  { tag: 'codex.AGENTS', tool: 'codex', user: (e) => path.join(codexHome(e), 'AGENTS.md') },
  { tag: 'AGENTS.override', tool: 'codex', project: 'AGENTS.override.md', user: (e) => path.join(codexHome(e), 'AGENTS.override.md') },
  { tag: 'GEMINI', tool: 'gemini', project: 'GEMINI.md', user: h('.gemini', 'GEMINI.md'), alsoReadBy: ['antigravity'] },
  { tag: 'antigravity.AGENTS', tool: 'antigravity', user: h('.gemini', 'AGENTS.md') },
  { tag: 'windsurf-global', tool: 'windsurf', project: '.devin/global_rules.md', user: h('.devin', 'global_rules.md') },
  { tag: 'windsurf-global-old', tool: 'windsurf', project: '.windsurf/global_rules.md', user: h('.codeium', 'windsurf', 'memories', 'global_rules.md'), legacy: true },
  { tag: 'windsurfrules', tool: 'windsurf', project: '.windsurfrules', alsoReadBy: ['cline'], legacy: true },
  { tag: 'AGENTS.local', tool: 'windsurf', project: 'AGENTS.local.md' },
  { tag: 'clinerules', tool: 'cline', project: '.clinerules', legacy: true },
  { tag: 'cline.AGENTS', tool: 'cline', user: h('.agents', 'AGENTS.md') },
  { tag: 'cursorrules', tool: 'cursor', project: '.cursorrules', alsoReadBy: ['cline'], legacy: true },
  { tag: 'roorules', tool: 'roo', project: '.roorules' },
  { tag: 'junie.AGENTS', tool: 'junie', project: '.junie/AGENTS.md', user: h('.junie', 'AGENTS.md') },
  { tag: 'junie-guidelines', tool: 'junie', project: '.junie/guidelines.md', legacy: true },
  { tag: 'junie-playbook', tool: 'junie', project: '.junie/playbook.md' },
  { tag: 'zed-rules', tool: 'zed', project: '.rules' },
  { tag: 'zed.AGENTS', tool: 'zed', user: c('zed', 'AGENTS.md') },
  { tag: 'opencode.AGENTS', tool: 'opencode', user: h('.config', 'opencode', 'AGENTS.md') },
  { tag: 'amp.AGENTS', tool: 'amp', user: h('.config', 'amp', 'AGENTS.md') },
  { tag: 'config.AGENTS', tool: 'amp', user: h('.config', 'AGENTS.md'), legacy: true },
];

/** A folder of Markdown files. `skip` names subfolders that hold something else. */
export interface FolderSpec { tool: Tool; kind: 'rule' | 'agent' | 'command'; ext: string; project: string[]; user: UserPath[]; skip?: string[] }
/** Keys are library kinds, so every folder here can also be used from the library. */
export const TOOL_FOLDERS = {
  'copilot-rule': { tool: 'copilot', kind: 'rule', ext: '.instructions.md', project: ['.github/instructions'], user: [h('.copilot', 'instructions')] },
  'copilot-agent': { tool: 'copilot', kind: 'agent', ext: '.agent.md', project: ['.github/agents'], user: [h('.copilot', 'agents')] },
  'copilot-prompt': { tool: 'copilot', kind: 'command', ext: '.prompt.md', project: ['.github/prompts'], user: [] },
  'windsurf-rule': { tool: 'windsurf', kind: 'rule', ext: '.md', project: ['.devin/rules', '.windsurf/rules'], user: [h('.devin', 'rules')] },
  'cline-rule': { tool: 'cline', kind: 'rule', ext: '.md', project: ['.clinerules', '.cline/rules'], user: [h('Documents', 'Cline', 'Rules'), h('.cline', 'rules')], skip: ['skills', 'workflows', 'hooks'] },
  'roo-rule': { tool: 'roo', kind: 'rule', ext: '.md', project: ['.roo/rules'], user: [h('.roo', 'rules')] },
  'kiro-rule': { tool: 'kiro', kind: 'rule', ext: '.md', project: ['.kiro/steering'], user: [h('.kiro', 'steering')] },
  'antigravity-rule': { tool: 'antigravity', kind: 'rule', ext: '.md', project: ['.agents/rules'], user: [h('.gemini', 'config', 'rules')] },
  'junie-rule': { tool: 'junie', kind: 'rule', ext: '.md', project: ['.junie/rules'], user: [] },
  'continue-rule': { tool: 'continue', kind: 'rule', ext: '.md', project: ['.continue/rules'], user: [h('.continue', 'rules')] },
} satisfies Record<string, FolderSpec>;
export type ToolFolderKind = keyof typeof TOOL_FOLDERS;

export interface SkillFolder { tool: Tool; project?: string; user?: UserPath; alsoReadBy?: Tool[] }
export const SKILL_FOLDERS: SkillFolder[] = [
  { tool: 'claude-code', project: '.claude/skills', alsoReadBy: ['cursor', 'copilot', 'cline', 'opencode', 'amp'] },
  { tool: 'claude-code', user: (e) => path.join(e.claudeDir, 'skills'), alsoReadBy: ['cursor', 'opencode', 'amp'] },
  { tool: 'shared', project: '.agents/skills', user: h('.agents', 'skills'), alsoReadBy: AGENTS_SKILL_READERS },
  { tool: 'cursor', project: '.cursor/skills', user: h('.cursor', 'skills') },
  { tool: 'copilot', project: '.github/skills', user: h('.copilot', 'skills') },
  { tool: 'codex', user: (e) => path.join(codexHome(e), 'skills') },
  { tool: 'gemini', project: '.gemini/skills', user: h('.gemini', 'skills') },
  { tool: 'antigravity', user: h('.gemini', 'config', 'skills') },
  { tool: 'windsurf', project: '.devin/skills', user: h('.config', 'devin', 'skills') },
  { tool: 'windsurf', project: '.windsurf/skills', user: h('.codeium', 'windsurf', 'skills') },
  { tool: 'cline', project: '.cline/skills', user: h('.cline', 'skills') },
  { tool: 'kiro', project: '.kiro/skills', user: h('.kiro', 'skills') },
  { tool: 'junie', project: '.junie/skills', user: h('.junie', 'skills') },
  { tool: 'opencode', project: '.opencode/skills', user: h('.config', 'opencode', 'skills') },
  { tool: 'amp', user: h('.config', 'agents', 'skills') },
  { tool: 'amp', user: h('.config', 'amp', 'skills') },
];

/** How a tool writes an MCP server down. */
export interface McpStyle {
  /** How a value refers to an environment variable; 'none' when the tool documents no way to. */
  ref: 'brace' | 'env' | 'opencode' | 'codex' | 'none';
  /** Fields where references work; all of them when left out. */
  refFields?: string[];
  /** `type` for a streamable HTTP server; no `type` is written when left out. */
  http?: string;
  /** Name of the URL field for streamable HTTP, when it is not `url`. */
  urlKey?: string;
  extra?: Record<string, unknown>;
  /** `${NAME:-default}` works too. */
  defaults?: boolean;
  /** What a remote server without a `type` means here; streamable HTTP unless set. */
  untyped?: 'sse';
  /** Remote servers must use streamable HTTP; older SSE servers do not work. */
  httpOnly?: boolean;
}
export interface McpFile {
  /** Stable id, stored nowhere but used in the UI and in calls. */
  id: string;
  tool: Tool;
  label: string;
  file: string;
  /** Path of the server map inside the file. */
  at: string[];
  style: McpStyle;
  /** Only this user reads the file, so real keys may be written. */
  private: boolean;
  alsoReadBy?: Tool[];
}

const CLAUDE: McpStyle = { ref: 'brace', http: 'http', defaults: true };
const ENV: McpStyle = { ref: 'env' };
const S: Record<string, McpStyle> = {
  vscode: { ref: 'env', http: 'http' }, copilot: { ref: 'brace', http: 'http', defaults: true, extra: { tools: ['*'] } }, codex: { ref: 'codex', httpOnly: true },
  gemini: { ref: 'brace', refFields: ['env'], urlKey: 'httpUrl', untyped: 'sse' }, antigravity: { ref: 'none', urlKey: 'serverUrl', httpOnly: true },
  cline: { ref: 'none', http: 'streamableHttp', untyped: 'sse' }, roo: { ref: 'env', refFields: ['args'], http: 'streamable-http' },
  brace: { ref: 'brace' }, none: { ref: 'none' }, opencode: { ref: 'opencode', httpOnly: true },
};

export function claudeJson(e: Env): string {
  return path.join(e.claudeDir === path.join(e.home, '.claude') ? e.home : e.claudeDir, '.claude.json');
}
function vscodeUser(e: Env): string {
  const base = process.platform === 'darwin' ? path.join(e.home, 'Library', 'Application Support') : conf(e);
  return path.join(base, 'Code', 'User', 'mcp.json');
}

/** Every MCP config of a project, or of the user level when `root` is undefined. */
export function mcpFiles(root: string | undefined, e: Env): McpFile[] {
  const f = (id: string, tool: Tool, label: string, file: string, at: string[], style: McpStyle, more: Partial<McpFile> = {}): McpFile => ({ id, tool, label, file, at, style, private: !root, ...more });
  const M = ['mcpServers'];
  if (!root) {
    const p = (...x: string[]) => path.join(e.home, ...x);
    return [
      f('claude-private', 'claude-code', '~/.claude.json', claudeJson(e), M, CLAUDE),
      f('cursor', 'cursor', '~/.cursor/mcp.json', p('.cursor', 'mcp.json'), M, ENV),
      f('vscode', 'copilot', 'VS Code user mcp.json', vscodeUser(e), ['servers'], S.vscode),
      f('copilot-cli', 'copilot', '~/.copilot/mcp-config.json', p('.copilot', 'mcp-config.json'), M, S.copilot),
      f('codex', 'codex', '~/.codex/config.toml', path.join(codexHome(e), 'config.toml'), ['mcp_servers'], S.codex),
      f('gemini', 'gemini', '~/.gemini/settings.json', p('.gemini', 'settings.json'), M, S.gemini),
      f('antigravity', 'antigravity', '~/.gemini/config/mcp_config.json', p('.gemini', 'config', 'mcp_config.json'), M, S.antigravity),
      f('windsurf', 'windsurf', 'devin/mcp_config.json', c('devin', 'mcp_config.json')(e), M, ENV),
      f('windsurf-old', 'windsurf', '~/.codeium/windsurf/mcp_config.json (older versions)', p('.codeium', 'windsurf', 'mcp_config.json'), M, ENV),
      f('cline', 'cline', '~/.cline cline_mcp_settings.json', p('.cline', 'data', 'settings', 'cline_mcp_settings.json'), M, S.cline),
      f('kiro', 'kiro', '~/.kiro/settings/mcp.json', p('.kiro', 'settings', 'mcp.json'), M, S.brace),
      f('junie', 'junie', '~/.junie/mcp/mcp.json', p('.junie', 'mcp', 'mcp.json'), M, S.none),
      f('zed', 'zed', 'Zed settings.json', c('zed', 'settings.json')(e), ['context_servers'], S.none),
      f('opencode', 'opencode', '~/.config/opencode/opencode.json', p('.config', 'opencode', 'opencode.json'), ['mcp', 'servers'], S.opencode),
      f('amp', 'amp', '~/.config/amp/settings.json', p('.config', 'amp', 'settings.json'), ['amp.mcpServers'], S.brace),
    ];
  }
  const p = (...x: string[]) => path.join(root, ...x);
  return [
    f('claude-shared', 'claude-code', '.mcp.json', p('.mcp.json'), M, CLAUDE, { alsoReadBy: ['copilot'] }),
    f('claude-private', 'claude-code', '~/.claude.json', claudeJson(e), ['projects', process.platform === 'win32' ? root.replace(/\\/g, '/') : root, 'mcpServers'], CLAUDE, { private: true }),
    f('cursor', 'cursor', '.cursor/mcp.json', p('.cursor', 'mcp.json'), M, ENV),
    f('vscode', 'copilot', '.vscode/mcp.json', p('.vscode', 'mcp.json'), ['servers'], S.vscode),
    f('codex', 'codex', '.codex/config.toml', p('.codex', 'config.toml'), ['mcp_servers'], S.codex),
    f('gemini', 'gemini', '.gemini/settings.json', p('.gemini', 'settings.json'), M, S.gemini),
    f('antigravity', 'antigravity', '.agents/mcp_config.json', p('.agents', 'mcp_config.json'), M, S.antigravity),
    f('windsurf', 'windsurf', '.devin/mcp_config.json', p('.devin', 'mcp_config.json'), M, ENV),
    f('roo', 'roo', '.roo/mcp.json', p('.roo', 'mcp.json'), M, S.roo),
    f('kiro', 'kiro', '.kiro/settings/mcp.json', p('.kiro', 'settings', 'mcp.json'), M, S.brace),
    f('junie', 'junie', '.junie/mcp/mcp.json', p('.junie', 'mcp', 'mcp.json'), M, S.none),
    f('zed', 'zed', '.zed/settings.json', p('.zed', 'settings.json'), ['context_servers'], S.none),
    f('opencode', 'opencode', 'opencode.json', p('opencode.json'), ['mcp', 'servers'], S.opencode),
    f('amp', 'amp', '.amp/settings.json', p('.amp', 'settings.json'), ['amp.mcpServers'], S.brace),
  ];
}

export const TOOL_LABEL: Record<Tool, string> = {
  shared: 'Shared by several tools', 'claude-code': 'Claude Code', cursor: 'Cursor', copilot: 'GitHub Copilot / VS Code', codex: 'Codex', gemini: 'Gemini CLI',
  antigravity: 'Antigravity', windsurf: 'Windsurf / Devin', cline: 'Cline', roo: 'Roo Code', kiro: 'Kiro', junie: 'Junie (JetBrains)', zed: 'Zed', opencode: 'OpenCode', continue: 'Continue', amp: 'Amp',
};
export const ALL_TOOLS = Object.keys(TOOL_LABEL) as Tool[];
export const REAL_TOOLS: Tool[] = ALL_TOOLS.filter((t) => t !== 'shared');

/** Folders in the home folder that show a tool is in use. */
export const TOOL_HOMES: Partial<Record<Tool, UserPath[]>> = {
  cursor: [h('.cursor')], copilot: [h('.copilot')], codex: [codexHome], gemini: [h('.gemini', 'settings.json')], antigravity: [h('.gemini', 'config'), h('.gemini', 'antigravity')],
  windsurf: [h('.devin'), h('.codeium', 'windsurf'), h('.windsurf')], cline: [h('.cline'), h('Documents', 'Cline')], roo: [h('.roo')], kiro: [h('.kiro')], junie: [h('.junie')],
  zed: [c('zed')], opencode: [h('.config', 'opencode')], continue: [h('.continue')], amp: [h('.config', 'amp')],
};

/** Folders in a project that belong to one of these tools. Used for finding projects and for watching. */
export const TOOL_DIRS = ['.claude', '.cursor', '.agents', '.codex', '.gemini', '.devin', '.windsurf', '.clinerules', '.cline', '.roo', '.kiro', '.junie', '.opencode', '.continue', '.amp', '.zed'];
/** Files in a project's top folder that belong to one of these tools. */
export const TOOL_ROOT_FILES = ['.mcp.json', 'opencode.json', ...new Set(INSTRUCTION_FILES.flatMap((i) => (i.project && !i.project.includes('/') ? [i.project] : [])))];

/**
 * The fewest skill folders that reach every chosen tool. `.claude/skills` and `.agents/skills` are each read
 * by many tools, so most setups need one or two.
 */
export function skillFoldersFor(tools: Tool[], user: boolean): SkillFolder[] {
  const usable = SKILL_FOLDERS.filter((f) => (user ? f.user : f.project));
  const reads = (f: SkillFolder, t: Tool) => f.tool === t || !!f.alsoReadBy?.includes(t);
  const left = new Set(tools.filter((t) => usable.some((f) => reads(f, t))));
  const out: SkillFolder[] = [];
  const take = (f: SkillFolder) => { out.push(f); for (const t of [...left]) if (reads(f, t)) left.delete(t); };
  if (left.has('claude-code')) take(usable.find((f) => f.tool === 'claude-code')!);
  while (left.size) take([...usable].sort((a, b) => [...left].filter((t) => reads(b, t)).length - [...left].filter((t) => reads(a, t)).length)[0]);
  return out.length ? out : [usable[0]];
}
