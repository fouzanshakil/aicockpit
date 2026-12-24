// Smoke test: launches a real VS Code with the built extension and runs suite.cjs inside it.
// Usage: npm run build && npm run test:smoke   (on Linux without a display: xvfb-run -a npm run test:smoke)
import { runTests } from '@vscode/test-electron';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
// A clean home and profile, so the run never reads or changes the real ~/.claude or ~/.cursor.
const shots = Boolean(process.env.AICOCKPIT_SMOKE_SHOTS);
const home = mkdtempSync(path.join(tmpdir(), shots ? 'h-' : 'aicockpit-home-'));
const userDir = path.join(home, 'user-data', 'User');
mkdirSync(userDir, { recursive: true });
writeFileSync(path.join(userDir, 'settings.json'), JSON.stringify({
  'window.newWindowDimensions': 'maximized',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.colorTheme': 'Default Dark Modern',
  'telemetry.telemetryLevel': 'off',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'git.openRepositoryInParentFolders': 'never',
  'extensions.ignoreRecommendations': true,
  'chat.disableAIFeatures': true,
}, null, 2));

// A plugin as Claude Code records it, so the run needs neither Claude Code nor the network.
const plugin = path.join(home, '.claude', 'plugins', 'cache', 'demo-tools', 'review-kit', '1.2.0');
cpSync(path.join(here, 'demo-plugin'), plugin, { recursive: true });
writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'review-kit@demo-tools': [{ scope: 'user', installPath: plugin, version: '1.2.0' }] } }));
writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'review-kit@demo-tools': true } }, null, 2));

// Other projects on this computer, for the automatic search. Git only needs the folder to be there to be found.
const others = {
  'shop-api': { 'AGENTS.md': '# Shop API\n\nRun `make test` before every commit.\n', '.claude/skills/db-migration/SKILL.md': '---\nname: db-migration\ndescription: Writes a safe database migration\n---\n\nWrite the migration and its rollback.\n' },
  'mobile-app': { 'CLAUDE.md': '# Mobile app\n\nUse the design tokens in theme.ts.\n', '.cursor/rules/screens.mdc': '---\ndescription: How screens are built\nglobs: src/screens/**\n---\n\nOne folder per screen.\n' },
  'old-website': { 'index.html': '<h1>Hello</h1>\n' },
};
for (const [name, files] of Object.entries(others)) {
  const dir = path.join(home, 'projects', name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', ...a], { cwd: dir });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'demo');
}

// For screenshots, copy the demo project into its own committed git repo, so the git badges
// read "committed" and paths stay short.
let workspace = path.join(here, 'demo-workspace');
if (shots) {
  workspace = path.join(home, 'projects', 'demo-app');
  cpSync(path.join(here, 'demo-workspace'), workspace, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', ...a], { cwd: workspace });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'demo');
}

try {
  await runTests({
    version: process.env.VSCODE_VERSION || 'stable',
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(here, 'suite.cjs'),
    launchArgs: [
      workspace,
      '--disable-extensions',
      '--disable-workspace-trust',
      '--user-data-dir', path.join(home, 'user-data'),
    ],
    extensionTestsEnv: { HOME: home, USERPROFILE: home, AICOCKPIT_SMOKE_SHOTS: process.env.AICOCKPIT_SMOKE_SHOTS || '' },
  });
} catch (err) {
  console.error('Smoke test failed:', err);
  process.exit(1);
}
