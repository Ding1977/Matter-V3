import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import YAML from 'yaml';

const root = process.argv[2] ?? '/Users/dingshaopeng/dsh-src';
const lock = YAML.parse(readFileSync(`${root}/pnpm-lock.yaml`, 'utf8'));
const importers = lock.importers ?? {};

// Package name -> path, completed from the generated config catalog (all 435).
const configCatalog = readFileSync(`${root}/docs/config-catalog.md`, 'utf8');
const catalogNameToPath = new Map();
for (const sec of configCatalog.split(/\n## /).slice(1)) {
  const head = sec.match(/^`(@deepseek-ai\/[^`]+)`/);
  if (!head) continue;
  const src = sec.match(/\[`(packages\/[^`:]+)/);
  if (src) catalogNameToPath.set(head[1], src[1].replace(/\/src\/.*$/, ''));
}
for (const line of configCatalog.split('\n')) {
  const m = line.match(/^\| `(@deepseek-ai\/[^`]+)` .*?\[`(packages\/[^`:]+)/);
  if (m) catalogNameToPath.set(m[1], m[2].replace(/\/src\/.*$/, ''));
}

const pathOf = new Map();
for (const path of Object.keys(importers)) {
  const m = path.match(/^packages\/([^/]+)\/([^/]+)$/);
  if (m) pathOf.set(path, { group: m[1], dir: m[2] });
}
const short = (p) => `${pathOf.get(p).group}/${pathOf.get(p).dir}`;

function resolveLink(importer, version) {
  if (typeof version !== 'string' || !version.startsWith('link:')) return undefined;
  const target = posix.normalize(posix.join(importer, version.slice(5)));
  return pathOf.has(target) ? target : undefined;
}

const edges = { runtime: [], dev: [], optional: [], external: [], outside: [] };
const nameToPath = new Map(catalogNameToPath);
for (const [importer, value] of Object.entries(importers)) {
  if (!pathOf.has(importer)) continue;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(value?.[field] ?? {})) {
      const target = resolveLink(importer, spec?.version);
      if (target === undefined) {
        if (typeof spec?.version === 'string' && spec.version.startsWith('link:')) {
          const outside = posix.normalize(posix.join(importer, spec.version.slice(5)));
          edges.outside.push({ from: importer, name, field, target: outside });
        } else {
          edges.external.push({ from: importer, name, field, version: spec?.version });
        }
        continue;
      }
      nameToPath.set(name, target);
      const type = field === 'dependencies' ? 'runtime' : field === 'devDependencies' ? 'dev' : 'optional';
      edges[type].push({ from: importer, to: target });
    }
  }
}

// peer graph from generated module-graph.md
const md = readFileSync(`${root}/docs/module-graph.md`, 'utf8');
const block = [...md.matchAll(/```mermaid\n([\s\S]*?)```/g)][0][1];
const pkg = new Map();
let group = null;
for (const line of block.split('\n')) {
  const g = line.match(/^  subgraph group_(\w+)\["packages\/([^"]+)"\]/);
  if (g) { group = g[2]; continue; }
  if (/^  end\s*$/.test(line)) { group = null; continue; }
  const p = line.match(/^    pkg_(\w+)\["([^"]+)"\]/);
  if (p && group) {
    const label = p[2];
    const full = `@deepseek-ai/dsh-${label}`;
    pkg.set(p[1], nameToPath.get(full) ?? `packages/${group}/${label}`);
  }
}
const peer = [];
for (const line of block.split('\n')) {
  const e = line.match(/^  pkg_(\w+) --> pkg_(\w+)/);
  if (e) peer.push({ from: pkg.get(e[1]), to: pkg.get(e[2]) });
}

const pairs = (list) => new Set(list.map((e) => `${e.from}\u0000${e.to}`));
const runtimeSet = pairs(edges.runtime);
const peerSet = pairs(peer);
const both = [...runtimeSet].filter((k) => peerSet.has(k)).map((k) => k.split('\u0000'));
const runtimeOnly = [...runtimeSet].filter((k) => !peerSet.has(k)).map((k) => k.split('\u0000'));
const peerOnly = [...peerSet].filter((k) => !runtimeSet.has(k)).map((k) => k.split('\u0000'));

function degree(list, key) {
  const m = new Map();
  for (const e of list) m.set(e[key], (m.get(e[key]) ?? 0) + 1);
  return m;
}
function top(map, n = 20) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)
    .map(([p, c]) => ({ p, short: short(p), group: pathOf.get(p)?.group, dir: pathOf.get(p)?.dir, n: c }));
}
function groupEdges(list) {
  const m = new Map();
  for (const e of list) {
    const k = `${pathOf.get(e.from)?.group} -> ${pathOf.get(e.to)?.group}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
function sccs(list) {
  const nodes = new Set();
  for (const e of list) { nodes.add(e.from); nodes.add(e.to); }
  const adj = new Map([...nodes].map((n) => [n, []]));
  for (const e of list) adj.get(e.from).push(e.to);
  let i = 0; const idx = new Map(); const low = new Map(); const st = []; const on = new Set(); const out = [];
  function dfs(v) {
    idx.set(v, i); low.set(v, i); i++; st.push(v); on.add(v);
    for (const w of adj.get(v)) {
      if (!idx.has(w)) { dfs(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const c = []; let w;
      do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v);
      if (c.length > 1) out.push(c.map(short).sort());
    }
  }
  for (const v of nodes) if (!idx.has(v)) dfs(v);
  return out.sort((a, b) => b.length - a.length);
}

const bundlePaths = [...pathOf.keys()].filter((p) => pathOf.get(p).group === 'bundle').sort();
const bundle = bundlePaths.map((p) => {
  const own = edges.runtime.filter((e) => e.from === p);
  return { path: p, short: short(p), runtimeDeps: own.length, targets: own.map((e) => short(e.to)).sort() };
});

const groups = {};
for (const [p, info] of pathOf) {
  groups[info.group] ??= { packages: 0, peerIn: 0, runtimeIn: 0, devIn: 0 };
  groups[info.group].packages += 1;
}
for (const e of peer) {
  const info = pathOf.get(e.to);
  if (info !== undefined) groups[info.group].peerIn += 1;
}
for (const e of edges.runtime) groups[pathOf.get(e.to)?.group].runtimeIn += 1;
for (const e of edges.dev) groups[pathOf.get(e.to)?.group].devIn += 1;

console.log(JSON.stringify({
  packages: pathOf.size,
  counts: {
    peer: peer.length,
    runtime: edges.runtime.length,
    dev: edges.dev.length,
    optional: edges.optional.length,
    external: edges.external.length,
    outside: edges.outside.length,
    both: both.length,
    runtimeOnly: runtimeOnly.length,
    peerOnly: peerOnly.length,
  },
  runtimeTopIn: top(degree(edges.runtime, 'to'), 25),
  runtimeTopOut: top(degree(edges.runtime, 'from'), 20),
  peerTopIn: top(degree(peer, 'to'), 25),
  bundles: bundle,
  runtimeGroupEdges: groupEdges(edges.runtime).slice(0, 30),
  peerGroupEdges: groupEdges(peer).slice(0, 30),
  sccs: { runtime: sccs(edges.runtime), dev: sccs(edges.dev), peer: sccs(peer) },
  bothSample: both.slice(0, 50).map(([a, b]) => `${short(a)} -> ${short(b)}`),
  groups: Object.entries(groups).sort((a, b) => b[1].packages - a[1].packages),
}, null, 2));
