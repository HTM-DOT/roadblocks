// Build client -> embed dist/index.html into server/inline-html.ts -> deploy Neon Function.
// Usage: npm run deploy:neon   |   npm run build:inline (no deploy)
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

execSync('npm run build:client', {
  stdio: 'inherit',
  env: { ...process.env, SINGLE_FILE: '1' },
});

const html = readFileSync('dist/index.html', 'utf8');
writeFileSync('server/inline-html.ts', `export const INDEX_HTML = ${JSON.stringify(html)};\n`);
console.log(`server/inline-html.ts updated (${(html.length / 1024).toFixed(1)} KB)`);

if (process.argv.includes('--no-deploy')) process.exit(0);

// neon CLI needs Node >= 20.19; the Nodist shim pins an older node, so pick a newer one explicitly.
const [maj, min] = process.versions.node.split('.').map(Number);
const node = maj > 20 || (maj === 20 && min >= 19)
  ? process.execPath
  : process.env.NEON_NODE ?? 'C:/Program Files/nodejs/node.exe';
const cli = `${execSync('npm root -g').toString().trim()}/neon/dist/cli.js`;

execFileSync(node, [cli, 'functions', 'deploy', 'roadblocks',
  '--src', 'server/neon-function.ts', '--project-id', 'hidden-rice-32653580'], { stdio: 'inherit' });
