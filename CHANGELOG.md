# Changelog

All notable changes to AICockpit are listed here.

## 0.1.0

First public release.

### Added
- Projects view: every project with all of its agent files, and your user-level setup at the top. Projects are found automatically by their git repos, after you choose where to look, or added by hand.
- Claude Code plugins: what each one contains, on and off for all projects or one project, and install, update and uninstall through Claude Code's own command.
- Checkboxes in the Projects view that turn instruction files, rules, skills, agents, commands and MCP servers on or off, for Claude Code only or for every tool.
- Support for GitHub Copilot, Codex, Gemini CLI, Antigravity, Windsurf / Devin, Cline, Roo Code, Kiro, Junie, Zed, OpenCode, Continue and Amp: their instruction files, rules, skills and MCP servers.
- `CLAUDE.md`, `AGENTS.md` and other instruction files as library items, which can be written to any tool's instruction file.
- Library: a folder you choose that collects every instruction file, skill, MCP server, agent, command, rule, hook and output style from your projects, with a checkbox per project to add or remove each one.
- Claude user-level setup: use library items in all projects, and open or create `~/.claude/CLAUDE.md` and `settings.json`.
- MCP keys are kept out of the library and out of project files, in the editor's secret storage. Each project keeps its own keys.
- Dashboard with counts, search, sorting and filters by tool, type, scope, state and git status. It updates in place on every rescan.
- Git badges that show whether each file is committed, untracked, ignored or kept local only. Programs named in a project's git config are never run.
- Files that a project only links to, outside itself, are shown but not copied into the library.
- Effective context view and command: for the open folder, what each tool reads at the start and in which order, what it reads later, and its skills. Replaced, skipped and turned-off items are shown in a lighter color with the reason.
- Warnings for very large files and for files loaded twice through a symlink.
- Status bar item with the item count and a health warning.
- Toggles for Claude Code skills and `.mcp.json` servers through `.claude/settings.local.json`, with comments kept and a backup outside the project.
- Templates to create skills, agents, commands and Cursor rules, never overwriting a file.
- Reveal Config Folder for user and project `.claude` and `.cursor` folders.
- MCP `env` and header values are masked by default.

### Fixed
- The bundled extension failed to start in VS Code and Cursor ("Cannot find module './impl/format'") because the JSONC parser was bundled from its UMD build. It now uses the ES module build.
