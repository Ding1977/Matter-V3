import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const workspace = process.cwd();
const root = process.argv[2] ?? resolve(homedir(), 'dsh-src');
const outDir = process.argv[3] ?? 'default-workspace';
const CHECK = process.argv.includes('--check');

const inputPaths = [
  `${root}/pnpm-lock.yaml`,
  `${root}/docs/module-graph.md`,
  `${root}/docs/config-catalog.md`,
];
const outputPaths = [
  `${outDir}/dsh-deps-summary.json`,
  `${outDir}/dsh-deps-edges.json`,
  `${outDir}/dsh-peer-groups.mmd`,
  `${outDir}/dsh-runtime-groups.mmd`,
  `${outDir}/dsh-dev-groups.mmd`,
  `${outDir}/dsh-deps-gallery.html`,
  `${outDir}/dsh-deps-gallery.md`,
];
const manifestPath = `${outDir}/dsh-deps-manifest.json`;

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const hashIfExists = (path) => existsSync(path) ? sha(path) : null;

function run(args, label, allowStale = false) {
  const result = spawnSync(process.execPath, args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0 && !(allowStale && result.status === 1)) {
    console.error(`${label} failed (exit ${result.status ?? '?'})`);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = 1;
  }
  return result;
}

let stale = [];

// Summary is produced on stdout by analyze; compare/write it here.
const analyze = run([`${outDir}/analyze-dsh-deps.mjs`, root], 'analyze');
if (analyze.status === 0) {
  const summaryPath = `${outDir}/dsh-deps-summary.json`;
  if (CHECK) {
    const current = hashIfExists(summaryPath);
    const next = createHash('sha256').update(analyze.stdout).digest('hex');
    if (current !== next) stale.push(summaryPath);
    else console.log(`ok: ${summaryPath}`);
  } else {
    writeFileSync(summaryPath, analyze.stdout);
    console.log(`wrote ${summaryPath}`);
  }
}

const flag = CHECK ? ['--check'] : [];
for (const [script, args, label] of [
  ['export-dsh-edges.mjs', [root, `${outDir}/dsh-deps-edges.json`], 'export edges'],
  ['render-group-mermaid.mjs', [`${outDir}/dsh-deps-edges.json`, outDir], 'render mermaid'],
  ['build-gallery.mjs', [outDir], 'build gallery'],
]) {
  const result = run([`${outDir}/${script}`, ...args, ...flag], label, CHECK);
  if (result.status === 0 && result.stdout) process.stdout.write(result.stdout);
  if (CHECK && result.status !== 0) stale.push(`${outDir}/${script}`);
}

const inputs = Object.fromEntries(inputPaths.map((path) => [path.replace(`${root}/`, ''), sha(path)]));
const outputs = Object.fromEntries(outputPaths.map((path) => [path.replace(`${outDir}/`, ''), hashIfExists(path)]));
const manifest = JSON.stringify({ inputs, outputs }, null, 2);

if (CHECK) {
  let current = '';
  try { current = readFileSync(manifestPath, 'utf8'); } catch { /* missing means stale */ }
  if (current !== manifest) stale.push(manifestPath);
  else console.log(`ok: ${manifestPath}`);
  stale = [...new Set(stale)];
  if (stale.length > 0) {
    console.error(`stale: ${stale.join(', ')}`);
    console.error('run: node default-workspace/refresh-dsh-deps.mjs <dsh-root> <outDir>');
    process.exitCode = 1;
  } else {
    console.log('all dependency graph artifacts are current');
  }
} else {
  writeFileSync(manifestPath, manifest);
  console.log(`wrote ${manifestPath}`);
}
