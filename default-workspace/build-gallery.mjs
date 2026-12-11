import { readFileSync, writeFileSync } from 'node:fs';

const dir = process.argv[2] ?? 'default-workspace';
const CHECK = process.argv.includes('--check');
const diagrams = [
  ['peer', 'Peer dependency graph（共享服务契约）', 'dsh-peer-groups.mmd'],
  ['runtime', 'Runtime dependency graph（实现组合）', 'dsh-runtime-groups.mmd'],
  ['dev', 'Dev dependency graph（测试/类型）', 'dsh-dev-groups.mmd'],
];
const blocks = diagrams.map(([id, title, file]) => ({
  id, title, file, code: readFileSync(`${dir}/${file}`, 'utf8').trim(),
}));

const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>DSH dependency graphs</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; margin: 24px; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  h2 { font-size: 18px; margin: 32px 0 4px; }
  p { margin: 4px 0 12px; color: #666; }
  .card { border: 1px solid #ddd; border-radius: 10px; padding: 16px; margin: 20px 0; overflow: auto; }
  .diagram { min-width: 900px; }
  code { background: #f4f4f4; padding: 1px 4px; border-radius: 4px; }
  @media (prefers-color-scheme: dark) {
    body { background: #111; color: #eee; }
    p { color: #aaa; }
    .card { border-color: #333; }
    code { background: #222; }
  }
</style>
</head>
<body>
<h1>DSH 官方包依赖图</h1>
<p>数据源：<code>pnpm-lock.yaml</code> importers + <code>docs/module-graph.md</code> + <code>docs/config-catalog.md</code>。图为组级（<code>packages/&lt;group&gt;</code>），边上的数字是包级边数。</p>
${blocks.map((b) => `<section class="card">
  <h2>${esc(b.title)}</h2>
  <p><code>${esc(b.file)}</code></p>
  <div class="diagram">
  <pre class="mermaid">${esc(b.code)}</pre>
  </div>
</section>`).join('\n')}
<script src="../node_modules/mermaid/dist/mermaid.min.js"></script>
<script>
  mermaid.initialize({ startOnLoad: true, theme: 'default', securityLevel: 'loose', flowchart: { htmlLabels: true, curve: 'basis' } });
</script>
</body>
</html>
`;
const htmlPath = `${dir}/dsh-deps-gallery.html`;
if (CHECK) {
  let current = '';
  try { current = readFileSync(htmlPath, 'utf8'); } catch { /* missing means stale */ }
  if (current !== html) { console.error(`stale: ${htmlPath}`); process.exitCode = 1; }
  else console.log(`ok: ${htmlPath}`);
} else {
  writeFileSync(htmlPath, html);
}

const md = `# DSH 官方包依赖图

> 数据源：\`pnpm-lock.yaml\` importers + \`docs/module-graph.md\` + \`docs/config-catalog.md\`。
> 组级图（\`packages/<group>\`），边上的数字是包级边数。

${blocks.map((b) => `## ${b.title}

来源：\`${b.file}\`

\`\`\`mermaid
${b.code}
\`\`\`
`).join('\n').trimEnd()}
`;
const mdPath = `${dir}/dsh-deps-gallery.md`;
if (CHECK) {
  let current = '';
  try { current = readFileSync(mdPath, 'utf8'); } catch { /* missing means stale */ }
  if (current !== md) { console.error(`stale: ${mdPath}`); process.exitCode = 1; }
  else console.log(`ok: ${mdPath}`);
} else {
  writeFileSync(mdPath, md);
}

if (!CHECK) console.log('wrote dsh-deps-gallery.html and dsh-deps-gallery.md');
