import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const edgesPath = process.argv[2]?.endsWith('.json')
  ? process.argv[2]
  : 'default-workspace/dsh-deps-edges.json';
const args = process.argv[2]?.endsWith('.json') ? process.argv.slice(3) : process.argv.slice(2);
const command = args[0] ?? 'help';
const target = args[1];
const JSON_OUT = args.includes('--json');
const data = JSON.parse(readFileSync(edgesPath, 'utf8'));

function groupOf(p) { return p?.split('/')[0]; }
function list(list, key, value) {
  return [...new Set(list.filter((e) => e[key] === value).map((e) => key === 'to' ? e.from : e.to))].sort();
}
function reverseRuntimeRoots(pkg) {
  const rev = new Map();
  for (const e of data.runtime) {
    if (!rev.has(e.to)) rev.set(e.to, []);
    rev.get(e.to).push(e.from);
  }
  const roots = [];
  const seen = new Set([pkg]);
  const queue = [[pkg]];
  while (queue.length > 0) {
    const path = queue.shift();
    const node = path.at(-1);
    for (const parent of rev.get(node) ?? []) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      const next = [...path, parent];
      if (groupOf(parent) === 'bundle') roots.push(next.reverse());
      else queue.push(next);
    }
  }
  return roots.sort((a, b) => a.length - b.length || a.join('>').localeCompare(b.join('>')));
}
function card(pkg) {
  const peerDependents = list(data.peer, 'to', pkg);
  const peerDependencies = list(data.peer, 'from', pkg);
  const runtimeDependents = list(data.runtime, 'to', pkg);
  const runtimeDependencies = list(data.runtime, 'from', pkg);
  const devDependents = list(data.dev, 'to', pkg);
  const devDependencies = list(data.dev, 'from', pkg);
  const bundleRoots = reverseRuntimeRoots(pkg);
  return {
    package: pkg,
    group: groupOf(pkg),
    peer: { dependents: peerDependents, dependencies: peerDependencies },
    runtime: { dependents: runtimeDependents, dependencies: runtimeDependencies },
    dev: { dependents: devDependents.slice(0, 20), dependencies: devDependencies.slice(0, 20) },
    bundleRoots,
  };
}
function printCard(c) {
  console.log(`package: ${c.package} (${c.group})`);
  console.log(`\npeer dependents (${c.peer.dependents.length}): ${c.peer.dependents.join(', ') || '-'}`);
  console.log(`peer dependencies (${c.peer.dependencies.length}): ${c.peer.dependencies.join(', ') || '-'}`);
  console.log(`\nruntime dependents (${c.runtime.dependents.length}): ${c.runtime.dependents.join(', ') || '-'}`);
  console.log(`runtime dependencies (${c.runtime.dependencies.length}): ${c.runtime.dependencies.join(', ') || '-'}`);
  console.log(`\nbundle roots:`);
  if (c.bundleRoots.length === 0) console.log('  -');
  else for (const path of c.bundleRoots) console.log(`  ${path.join(' -> ')}`);
  console.log(`\ndev dependents (${c.dev.dependents.length}): ${c.dev.dependents.join(', ') || '-'}`);
  console.log(`dev dependencies (${c.dev.dependencies.length}): ${c.dev.dependencies.join(', ') || '-'}`);
}

switch (command) {
  case 'impact':
  case 'card': {
    if (!target) { console.error('usage: dsh-deps.mjs impact <group/dir> [--json]'); process.exit(2); }
    const c = card(target);
    if (JSON_OUT) console.log(JSON.stringify(c, null, 2));
    else printCard(c);
    break;
  }
  case 'bundles': {
    if (!target) { console.error('usage: dsh-deps.mjs bundles <group/dir>'); process.exit(2); }
    const roots = reverseRuntimeRoots(target);
    console.log(JSON.stringify({ package: target, bundleRoots: roots }, null, 2));
    break;
  }
  case 'search': {
    if (!target) { console.error('usage: dsh-deps.mjs search <substring>'); process.exit(2); }
    const all = new Set([...data.runtime, ...data.peer, ...data.dev].flatMap((e) => [e.from, e.to]));
    console.log([...all].filter((p) => p.includes(target)).sort().join('\n'));
    break;
  }
  case 'check': {
    const result = spawnSync(process.execPath, ['default-workspace/refresh-dsh-deps.mjs', process.env.DSH_SRC ?? `${process.env.HOME}/dsh-src`, 'default-workspace', '--check'], { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  default:
    console.log(`usage:
  node default-workspace/dsh-deps.mjs impact <group/dir> [--json]
  node default-workspace/dsh-deps.mjs bundles <group/dir>
  node default-workspace/dsh-deps.mjs search <substring>
  node default-workspace/dsh-deps.mjs check

examples:
  node default-workspace/dsh-deps.mjs impact llm/llm
  node default-workspace/dsh-deps.mjs impact core/session --json
  node default-workspace/dsh-deps.mjs bundles tool-fs`);
}
