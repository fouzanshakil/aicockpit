# AICockpit

**See and manage every AI-agent file in one place, for Claude Code, Cursor, Copilot, Codex, Gemini, Windsurf and more.**

AICockpit finds the files that shape what your coding agents do — `CLAUDE.md`, `AGENTS.md`, skills, agents, commands, hooks, MCP servers and rules — and shows them in one sidebar and dashboard, project by project. It runs fully on your machine and sends nothing anywhere.

![The AICockpit dashboard and sidebar](media/screenshots/dashboard.png)

![The Projects view, with the effective context view](media/screenshots/sidebar.png)

## Features

- **Every project and its agent files.** The Projects view lists your projects. Open one to see all of its agent files, for [15 AI coding tools](#supported-tools). Your user-level setup is at the top. See [Projects](#projects).
- **Dashboard.** Counts, search, sorting and filters by tool, type, scope, state and git status. It updates in place when files change.
- **Your library.** Choose a folder, and every `CLAUDE.md`, `AGENTS.md`, skill, MCP server, agent, command, rule, hook and output style in your projects is copied there. Tick or untick a project to add or remove an item. See [The library](#the-library).
- **Claude setup for all projects.** Add library items to your user-level setup, and open or create `~/.claude/CLAUDE.md` and `~/.claude/settings.json`.
- **Git status on every file.** See at a glance which agent files are committed, untracked, ignored or kept local only.
- **Effective context.** For the folder you are working in, see what each tool reads at the start and in which order, what it reads later and when, and which skills it can use. Anything replaced or skipped is shown in a lighter color with the reason. See [Effective context](#effective-context).
- **Claude plugins.** See every installed Claude Code plugin with the skills, commands, agents, hooks and MCP servers it brings. Turn each one on or off for all projects or for one, and install, update or uninstall it. See [Claude plugins](#claude-plugins).
- **Health checks.** Spots problems such as a skill whose name differs from its folder, or a Cursor rule saved as `.md`. The status bar shows the item count and any issues.
- **Turn items on or off.** Untick an instruction file, rule, skill, agent, command or MCP server in the Projects view to turn it off, and tick it to bring it back. See [On and off](#on-and-off).
- **Create from templates.** New skills, agents, commands and Cursor rules, without ever overwriting a file.
- **Find projects automatically, with your consent.** AICockpit can look for git repos in your home folder or in folders you choose. It only reads, and skips caches and hidden folders.
- **Private by default.** MCP `env` and header values are masked. No telemetry, and no network calls of its own.

## Supported tools

| Tool | Instruction files | Rules | Skills | MCP servers |
| --- | --- | --- | --- | --- |
| Claude Code | `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` | `.claude/rules` | `.claude/skills` | `.mcp.json`, `~/.claude.json` |
| Cursor | `AGENTS.md`, `.cursorrules` | `.cursor/rules` | `.cursor/skills`, `.agents/skills`, `.claude/skills` | `.cursor/mcp.json` |
| GitHub Copilot / VS Code | `.github/copilot-instructions.md`, `AGENTS.md` | `.github/instructions` | `.github/skills`, `.agents/skills`, `.claude/skills` | `.vscode/mcp.json`, `~/.copilot/mcp-config.json` |
| Codex | `AGENTS.md`, `AGENTS.override.md` | | `.agents/skills` | `.codex/config.toml` |
| Gemini CLI | `GEMINI.md` | | `.gemini/skills`, `.agents/skills` | `.gemini/settings.json` |
| Antigravity | `AGENTS.md`, `GEMINI.md` | `.agents/rules` | `.agents/skills` | `.agents/mcp_config.json` |
| Windsurf / Devin | `AGENTS.md`, `.devin/global_rules.md`, `.windsurfrules` | `.devin/rules`, `.windsurf/rules` | `.devin/skills`, `.agents/skills` | `.devin/mcp_config.json` |
| Cline | `AGENTS.md`, `.clinerules` | `.clinerules/`, `.cline/rules` | `.cline/skills`, `.claude/skills` | user level only |
| Roo Code | `AGENTS.md`, `.roorules` | `.roo/rules` | | `.roo/mcp.json` |
| Kiro | `AGENTS.md` | `.kiro/steering` | `.kiro/skills`, `.agents/skills` | `.kiro/settings/mcp.json` |
| Junie (JetBrains) | `AGENTS.md`, `.junie/AGENTS.md` | `.junie/rules` | `.junie/skills`, `.agents/skills` | `.junie/mcp/mcp.json` |
| Zed | `.rules`, `AGENTS.md`, `CLAUDE.md` and others (first match) | | `.agents/skills` | `.zed/settings.json` |
| OpenCode | `AGENTS.md` | | `.opencode/skills`, `.agents/skills`, `.claude/skills` | `opencode.json` |
| Continue | | `.continue/rules` | | not yet |
| Amp | `AGENTS.md` | | `.agents/skills`, `.claude/skills` | `.amp/settings.json` |

The matching user-level files are covered too, such as `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`. AICockpit itself runs in VS Code, Cursor and other editors built on VS Code. For JetBrains and Zed it manages the files, but does not run inside those editors.

## Projects

The Projects view is the other side of the library: the library shows where each item is used, and Projects shows what each project has.

- **Global (user-level)** at the top is your own setup, which every project gets.
- **Projects open in this window** come next, already unfolded. The others follow by name. Open one to see its instruction files, rules, skills, agents, commands, MCP servers, hooks, settings and plugins.
- **Find projects automatically.** Click **Find all projects on this computer...** or the search button, then choose your home folder or other folders. AICockpit lists every git repo there, and other folders that have agent files. It looks again when the editor starts and when you click **Rescan**. It goes 5 folders deep and lists up to 500 projects. Reading git status never runs a program that a project's git config names.
- **Add a project by hand** with the folder button. This also brings back a project you removed.
- **Right-click a project** to choose its library items, create a skill, agent, command or rule in it, open it in a new window, or remove it from the list. Removing never touches the project's files.
- Found repos without agent files are together in one folded row at the bottom.

If you use the library with automatic collecting on, agent files in the projects it finds are copied into the library too.

## On and off

![The Projects view with a checkbox for each item](media/screenshots/switches.png)

Each item in the Projects view has a checkbox. Unticking it turns it off in one of two ways:

- **For Claude Code only.** `CLAUDE.md` files, `.claude/rules`, skills, subagents and MCP servers are switched off in your own Claude settings, usually `.claude/settings.local.json`. The file stays as it is, and other tools and teammates keep it. Settings files are backed up first, and comments are kept.
- **For every tool.** Most tools have no such setting, so the file gets `.off` at the end of its name, for example `AGENTS.md.off`, and no tool finds it. Ticking it puts the name back. AICockpit asks first when several of your tools read the file or when it is in git, because teammates would get the change too.

When both ways are possible and another of your tools reads the item, you choose. MCP servers of Codex, Cline, Roo Code, Kiro and OpenCode use the on/off key of that tool. Claude plugins have a checkbox too, see [below](#claude-plugins). Items without a safe switch, such as hooks, settings, user-level Claude MCP servers and Cursor's MCP servers, have no checkbox. The Library can add or remove hooks and MCP servers.

## Claude plugins

![Claude plugins in the Library view, with a checkbox per project](media/screenshots/plugins.png)

Plugins from Claude Code marketplaces, plugin folders in `.claude/skills` and plugins synced from your claude.ai account are listed under **Plugins** in the Projects view. Open one to see what it contains, and click a part to read its file.

- **On or off for all projects.** The checkbox under **Global (user-level)** changes `~/.claude/settings.json`.
- **On or off for one project.** Right-click a plugin and choose **Choose Where a Claude Plugin Is On...**, or tick projects under **Claude Plugins** in the Library view. This is saved in the project's `.claude/settings.local.json`, so it is only for you, even when the project turns the plugin on for everyone. A plugin that is not installed for that project yet is installed first.
- **Install.** Run **AICockpit: Install Claude Plugin...** to pick from your marketplaces, then choose all projects, one project only for you, or one project for everyone in it. **AICockpit: Add Claude Plugin Marketplace...** adds a GitHub repo, git URL or folder.
- **Update or uninstall** from the right-click menu.
- **In Effective context,** each plugin's skills, commands and subagents appear by the name you call them, such as `/my-plugin:review`. A plugin that is off or not installed is one row in a lighter color. Its hooks and MCP servers are listed only under the plugin itself.

Installing, updating and uninstalling run Claude Code's own `claude plugin` command, so Claude Code has to be on this computer. If it is not found, set `aicockpit.claudePath`. Plugins can run code on your computer, so install only plugins you trust. If a plugin's marketplace wants to run a command during the install, AICockpit does not approve it for you and offers to open the command in a terminal.

Sessions that are already open pick up a change after `/reload-plugins`. Claude Code loads a project's own plugins only in folders that you have trusted in Claude Code. Plugins that your organization sets cannot be changed.

## Effective context

![What Claude Code reads, with a replaced file in a lighter color](media/screenshots/context.png)

For each tool, the view shows:

- **Read at the start:** instruction files and rules, numbered in reading order.
- **Read later:** rules for certain files, and instruction files in subfolders, with when they apply.
- **Skills:** the tool knows their names and descriptions from the start, and reads the full text only when a task matches or you call one.

Items in a lighter color are not used, and the text beside them says why: replaced by another file, skipped by the tool, or turned off. Most tools join their instruction files instead of replacing one with another, so several `CLAUDE.md` files can all be in normal color. A line at the top says what happens when they disagree. With two skills of the same name, the one that loses is lighter. Where a tool's documentation does not say which one wins, both stay in normal color with a warning.

The order comes from each tool's documentation in December 2026, not from watching the tools run.

## The library

![The Library view with a checkbox for each item](media/screenshots/library.png)

Run **AICockpit: Choose Library Folder...** or use the button in the Library view. The library is a plain folder that you can open, edit and back up:

```
instructions/<project>.CLAUDE.md, <project>.AGENTS.md ...
skills/<name>/SKILL.md    agents/  commands/  rules/  output-styles/  cursor-rules/  copilot-rules/ ...
mcp/<server>.json         hooks/<name>/hook.json
```

- **Everything lands in the library.** Items already in your projects and user-level setup are copied in, and so is anything you install in a project later. Turn this off with `aicockpit.library.autoCollect`.
- **Pick where each item is used.** In the Library view, open an item and tick the projects that should have it, or switch to **Library by Project** and tick items. **All projects (user level)** is your own Claude setup, which every project gets. Every project from the Projects view is listed, also the ones without agent files.
- **Instruction files** (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md` and the rest) are named after the project they came from. When you tick one for another project, you choose which files to write, so a `CLAUDE.md` can also become an `AGENTS.md`. AICockpit asks before replacing a file. Files in subfolders are listed but not collected, and relative `@imports` are not followed.
- **Skills and MCP servers reach every tool you use.** Skills go into as few folders as your tools need, often just `.claude/skills` and `.agents/skills`. MCP servers are written in each tool's own format. AICockpit finds your tools by their folders in your home folder. Change the list with **AICockpit: Choose Your AI Tools...**.
- **Rules stay with their tool.** Each tool has its own rule format, so a Cursor rule is not turned into a Windsurf rule.
- **Projects get real copies**, so they work without the extension and can be committed. If a copy is changed, it is marked as different from the library. Right-click it to update it, or to save that version to the library.
- **Two items with the same name but different content** are not merged. The library keeps the first, and the other is marked as different.
- **Unticking removes the project's copy only.** The library keeps the item, and every file that is replaced or removed is backed up in the extension's storage folder first.

**Links.** A project can contain links to files elsewhere on your computer. AICockpit shows those items but does not copy them into the library. Links in your own user-level setup work as usual.

**MCP keys.** Values that look like keys are not written to the library. The library stores a `${NAME}` reference, and the real value is kept in your editor's secret storage. When you add a server to a project you choose the tools and the place. Files that only you read, such as `~/.claude.json`, get your saved keys. Each project keeps its own keys, also when two projects have a server with the same name. Files in a project get references only, so the named variables have to be set in your environment. Some tools cannot read variables from a project file. AICockpit then refuses, and you can add the server under **All projects** instead. Detection is careful but not perfect, so look through `mcp/` before you share your library.

**Not in the library:** hooks of tools other than Claude Code, and Continue's MCP blocks. Claude plugins are listed in the Library view, but they stay in their marketplaces and are not copied. A hook with a key in its command is skipped.

## Commands

Open the Command Palette and type **AICockpit**:

| Command | What it does |
| --- | --- |
| AICockpit: Open Dashboard | Opens the dashboard |
| AICockpit: Show Effective Context | Lists what one tool uses in a folder, in order, and what it leaves out |
| AICockpit: New Skill / Agent / Command / Rule | Creates a file from a template |
| AICockpit: Find Projects Automatically... | Looks for git repos and folders with agent files, where you allow it |
| AICockpit: Stop Finding Projects in a Folder... | Stops looking in a folder |
| AICockpit: Choose Library Folder... | Sets where your library is kept |
| AICockpit: Use Library Item in Projects... | Picks the projects that use one item |
| AICockpit: Choose Library Items for a Project... | Picks the items one project uses |
| AICockpit: Choose Your AI Tools... | Sets which tools library items are added for |
| AICockpit: New Library Item... | Creates a skill, MCP server, agent, command or rule in the library |
| AICockpit: Collect Items into the Library... | Collects now, and can bring back deleted items |
| AICockpit: Install Claude Plugin... | Installs a plugin from your marketplaces, after you confirm |
| AICockpit: Add Claude Plugin Marketplace... | Adds a source of plugins to Claude Code |
| AICockpit: Choose Where a Claude Plugin Is On... | Picks the projects that use one plugin |
| AICockpit: Add Projects... / Remove Project... | Adds projects to the list, or takes them out of it |
| AICockpit: Claude Setup for All Projects... | Opens your user-level Claude files and library choices |
| AICockpit: Reveal Config Folder | Opens a `.claude` or `.cursor` folder in Finder or Explorer |
| AICockpit: Rescan | Scans again, and looks for new projects |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `aicockpit.scanDepth` | `4` | How deep to look for nested `CLAUDE.md`, `AGENTS.md` and skills |
| `aicockpit.extraRoots` | `[]` | Folders to look in for projects; `~` is your home folder (machine-level only) |
| `aicockpit.extraRootDepth` | `5` | How many folder levels to go down when looking for projects |
| `aicockpit.library.folder` | none | Your library folder (machine-level only) |
| `aicockpit.library.autoCollect` | `true` | Copy new items from projects into the library |
| `aicockpit.tools` | found automatically | The AI tools you use (machine-level only) |
| `aicockpit.projects` | `[]` | Projects to show even when they are not open (machine-level only) |
| `aicockpit.hiddenProjects` | `[]` | Found projects you removed from the list (machine-level only) |
| `aicockpit.claudePath` | found automatically | The `claude` command used for plugins (machine-level only) |
| `aicockpit.maskSecrets` | `true` | Mask MCP `env` and header values |

## Install

Open the Extensions view, search for **AICockpit**, and click **Install**. VS Code installs it from the Visual Studio Marketplace. Cursor, VSCodium and other editors built on VS Code can use [Open VSX](https://open-vsx.org/extension/fouzanshakil/aicockpit).

To install from a `.vsix` file instead:

- **VS Code:** open the Extensions view, click the **...** menu at its top, choose **Install from VSIX...**, and pick the file. Or run `code --install-extension aicockpit-0.1.0.vsix`.
- **Cursor:** open the Extensions view, click the **...** menu, choose **Install from VSIX...**, and pick the file. Or drag the file onto the Extensions view.

Then click the gauge icon in the Activity Bar.

## Requirements

VS Code 1.90 or later, or Cursor. Works on macOS, Windows and Linux. In untrusted workspaces AICockpit is read-only and does not run git.

## Privacy

AICockpit reads files on your machine. It changes a project or your user-level setup only when you use a toggle, a template, a library checkbox or a plugin command. Once you choose a library folder, it also copies new items into that folder. It makes no network requests and collects no telemetry. Installing or updating a plugin, listing plugins to install, or adding a marketplace starts Claude Code's own `claude` command, which does use the network.

## Develop

```
npm ci
npm run build        # typecheck + bundle
npm test             # unit tests
npm run test:smoke   # runs the extension in a real VS Code (on Linux: xvfb-run -a npm run test:smoke)
npm run package      # builds aicockpit-<version>.vsix
```

Press F5 in VS Code or Cursor to launch the extension host. CI builds the `.vsix` on every push to `main` and attaches it to a draft GitHub release.

## License

[MIT](LICENSE)
