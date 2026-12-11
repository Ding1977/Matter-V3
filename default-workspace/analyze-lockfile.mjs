import { readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import YAML from 'yaml';

const lockPath = process.argv[2] ?? '/Users/dingshaopeng/dsh-src/pnpm-lock.yaml';
const lock = YAML.parse(readFileSync(lockPath, 'utf8'));
const importers = lock.importers ?? {};

const pathOf = new Map(); // path -> {group, dir}
for (const path of Object.keys(importers)) {
  const m = path.match(/^packages\/([^/]+)\/([^/]+)$/);
  if (m) pathOf.set(path, { group: m[1], dir: m[2] });
}

function resolveLink(importer, version) {
  if (typeof version !== 'string' || !version.startsWith('link:')) return undefined;
  const target = posix.normalize(posix.join(importer, version.slice(5)));
  return pathOf.has(target) ? target : undefined;
}

const graphs = { runtime: [], dev: [], optional: [], external: [] };
for (const [importer, value] of Object.entries(importers)) {
  if (!pathOf.has(importer)) continue;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = value?.[field] ?? {};
    for (const [name, spec] of Object.entries(deps)) {
      const target = resolveLink(importer, spec?.version);
      if (target === undefined) {
        graphs.external.push({ from: importer, name, field, version: spec?.version });
        continue;
      }
      const type = field === 'dependencies' ? 'runtime' : field === 'devDependencies' ? 'dev' : 'optional';
      graphs[type].push({ from: importer, fromGroup: pathOf.get(importer).group, to: target, toGroup: pathOf.get(target).group, name });
    }
  }
}

function top(edges, n = 20) {
  const m = new Map();
  for (const e of edges) m.set(e.to, (m.get(e.to) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)
    .map(([p, c]) => ({ path: p, group: pathOf.get(p)?.group, dir: pathOf.get(p)?.dir, in: c }));
}
function topOut(edges, n = 20) {
  const m = new Map();
  for (const e of edges) m.set(e.from, (m.get(e.from) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)
    .map(([p, c]) => ({ path: p, group: pathOf.get(p)?.group, dir: pathOf.get(p)?.dir, out: c }));
}
function groupEdges(edges) {
  const m = new Map();
  for (const e of edges) { const k = `${e.fromGroup} -> ${e.toGroup}`; m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
function sccs(edges) {
  const nodes = new Set();
  for (const e of edges) { nodes.add(e.from); nodes.add(e.to); }
  const adj = new Map([...nodes].map((n) => [n, []]));
  for (const e of edges) adj.get(e.from).push(e.to);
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
      if (c.length > 1) out.push(c.sort());
    }
  }
  for (const v of nodes) if (!idx.has(v)) dfs(v);
  return out.sort((a, b) => b.length - a.length);
}
const runtime = graphs.runtime;
const dev = graphs.dev;
const optional = graphs.optional;

const bundlePaths = [...pathOf.keys()].filter((p) => pathOf.get(p).group === 'bundle').sort();
const bundleComposition = bundlePaths.map((p) => {
  const own = runtime.filter((e) => e.from === p);
  return {
    path: p,
    group: pathOf.get(p).group,
    dir: pathOf.get(p).dir,
    runtimeDeps: own.length,
    targets: own.map((e) => e.to).sort(),
  };
});

// runtime edges that the peer graph does not have (by package path pair)
// peer graph is parsed from module-graph short names; use module-graph parser result if provided later.
console.log(JSON.stringify({
  importers: pathOf.size,
  edges: { runtime: runtime.length, dev: dev.length, optional: optional.length, external: graphs.external.length },
  runtimeTopIn: top(runtime, 25),
  runtimeTopOut: topOut(runtime, 25),
  devTopIn: top(dev, 15),
  runtimeGroupEdges: groupEdges(runtime).slice(0, 30),
  devGroupEdges: groupEdges(dev).slice(0, 20),
  runtimeSccs: sccs(runtime).map((c) => c.map((p) => `${pathOf.get(p).group}/${pathOf.get(p).dir}`)),
  devSccs: sccs(dev).map((c) => c.map((p) => `${pathOf.get(p).group}/${pathOf.get(p).dir}`)),
  bundleComposition,
}, null, 2));
