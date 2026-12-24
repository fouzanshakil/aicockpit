import { build, context } from 'esbuild';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const prod = process.argv.includes('--production');
const opts = { entryPoints: ['src/extension.ts'], bundle: true, outfile: 'dist/extension.js', format: 'cjs', platform: 'node', external: ['vscode'], mainFields: ['module', 'main'], sourcemap: !prod, minify: prod, metafile: true };

/** The licences of the libraries inside the bundle ask for their text to come along. Fails the build if one is missing. */
function writeNotices({ inputs }) {
  const dirs = [...new Set(Object.keys(inputs).flatMap((f) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1] ?? []))].sort();
  const parts = dirs.map((dir) => {
    const { name, version, license } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((f) => /^licen[sc]e/i.test(f));
    if (!file) throw new Error(`No licence file found for ${name}`);
    return `${name} ${version} (${license})\n\n${readFileSync(path.join(dir, file), 'utf8').trim()}\n`;
  });
  writeFileSync('dist/THIRD_PARTY_NOTICES.txt', `AICockpit includes these open-source libraries.\n\n${parts.join(`\n${'-'.repeat(72)}\n\n`)}`);
}

if (process.argv.includes('--watch')) { (await context(opts)).watch(); } else { writeNotices((await build(opts)).metafile); }
