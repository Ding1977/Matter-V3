import { readFileSync, writeFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(process.argv[2] ?? 'default-workspace/dsh-deps-edges.json', 'utf8'));
const outDir = process.argv[3] ?? 'default-workspace';
const CHECK = process.argv.includes('--check');

function groupOf(p) { return p.split('/')[0]; }
function id(g) { return `g_${g.replace(/[^a-zA-Z0-9]/g, '_')}`; }

function aggregate(edges) {
  const m = new Map();
  for (const e of edges) {
    const a = groupOf(e.from); const b = groupOf(e.to);
    if (a === b) continue;
    const k = `${a}\u0000${b}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

function render(name, edges, threshold = 1) {
  const agg = aggregate(edges);
  const groups = new Set();
  for (const k of agg.keys()) { const [a, b] = k.split('\u0000'); groups.add(a); groups.add(b); }
  const lines = [`flowchart LR`];
  for (const g of [...groups].sort()) lines.push(`  ${id(g)}["${g}"]`);
  for (const [k, n] of [...agg.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (n < threshold) continue;
    const [a, b] = k.split('\u0000');
    lines.push(`  ${id(a)} -->|${n}| ${id(b)}`);
  }
  const file = `${outDir}/${name}.mmd`;
  const text = lines.join('\n') + '\n';
  if (CHECK) {
    let current = '';
    try { current = readFileSync(file, 'utf8'); } catch { /* missing means stale */ }
    if (current !== text) { console.error(`stale: ${file}`); process.exitCode = 1; }
    else console.log(`ok: ${file}`);
  } else {
    writeFileSync(file, text);
    console.log(`wrote ${file} (${lines.length - 1} lines)`);
  }
}

render('dsh-peer-groups', data.peer, 1);
render('dsh-runtime-groups', data.runtime, 1);
render('dsh-dev-groups', data.dev, 5);
