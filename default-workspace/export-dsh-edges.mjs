import { readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import YAML from 'yaml';

const root = process.argv[2] ?? '/Users/dingshaopeng/dsh-src';
const out = process.argv[3] ?? '/Users/dingshaopeng/Documents/deepseek-harness/default-workspace/dsh-deps-edges.json';
const CHECK = process.argv.includes('--check');
const lock = YAML.parse(readFileSync(`${root}/pnpm-lock.yaml`, 'utf8'));
const importers = lock.importers ?? {};

const pathOf = new Map();
for (const path of Object.keys(importers)) {
  const m = path.match(/^packages\/([^/]+)\/([^/]+)$/);
  if (m) pathOf.set(path, { group: m[1], dir: m[2] });
}
const short = (p) => pathOf.get(p) ? `${pathOf.get(p).group}/${pathOf.get(p).dir}` : p;

const catalog = readFileSync(`${root}/docs/config-catalog.md`, 'utf8');
const nameToPath = new Map();
for (const sec of catalog.split(/\n## /).slice(1)) {
  const head = sec.match(/^`(@deepseek-ai\/[^`]+)`/);
  if (!head) continue;
  const src = sec.match(/\[`(packages\/[^`:]+)/);
  if (src) nameToPath.set(head[1], src[1].replace(/\/src\/.*$/, ''));
}
for (const line of catalog.split('\n')) {
  const m = line.match(/^\| `(@deepseek-ai\/[^`]+)` .*?\[`(packages\/[^`:]+)/);
  if (m) nameToPath.set(m[1], m[2].replace(/\/src\/.*$/, ''));
}

const edges = { runtime: [], dev: [], optional: [], external: [], outside: [] };
for (const [importer, value] of Object.entries(importers)) {
  if (!pathOf.has(importer)) continue;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(value?.[field] ?? {})) {
      const v = spec?.version;
      if (typeof v !== 'string' || !v.startsWith('link:')) {
        edges.external.push({ from: short(importer), name, field, version: v });
        continue;
      }
      const target = posix.normalize(posix.join(importer, v.slice(5)));
      if (!pathOf.has(target)) {
        edges.outside.push({ from: short(importer), name, field, target });
        continue;
      }
      nameToPath.set(name, target);
      const type = field === 'dependencies' ? 'runtime' : field === 'devDependencies' ? 'dev' : 'optional';
      edges[type].push({ from: short(importer), to: short(target) });
    }
  }
}

const md = readFileSync(`${root}/docs/module-graph.md`, 'utf8');
const block = [...md.matchAll(/```mermaid\n([\s\S]*?)```/g)][0][1];
const nodes = new Map();
let group = null;
for (const line of block.split('\n')) {
  const g = line.match(/^  subgraph group_(\w+)\["packages\/([^"]+)"\]/);
  if (g) { group = g[2]; continue; }
  if (/^  end\s*$/.test(line)) { group = null; continue; }
  const p = line.match(/^    pkg_(\w+)\["([^"]+)"\]/);
  if (p && group) {
    const full = `@deepseek-ai/dsh-${p[2]}`;
    nodes.set(p[1], nameToPath.get(full) ?? `packages/${group}/${p[2]}`);
  }
}
const peer = [];
for (const line of block.split('\n')) {
  const e = line.match(/^  pkg_(\w+) --> pkg_(\w+)/);
  if (e) peer.push({ from: short(nodes.get(e[1])), to: short(nodes.get(e[2])) });
}

const bundles = [...pathOf.keys()].filter((p) => pathOf.get(p).group === 'bundle').sort().map((p) => ({
  path: p,
  short: short(p),
  runtimeDeps: edges.runtime.filter((e) => e.from === short(p)).length,
}));

const text = JSON.stringify({ counts: {
  peer: peer.length, runtime: edges.runtime.length, dev: edges.dev.length, optional: edges.optional.length, outside: edges.outside.length,
}, peer, bundleComposition: bundles, ...edges }, null, 2);
if (CHECK) {
  let current = '';
  try { current = readFileSync(out, 'utf8'); } catch { /* missing means stale */ }
  if (current !== text) {
    console.error(`stale: ${out}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${out}`);
  }
} else {
  writeFileSync(out, text);
  console.log(`wrote ${out}`);
}
