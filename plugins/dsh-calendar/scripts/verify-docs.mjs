// Plugin-local documentation gate equivalent to the repository's wrap, link and
// budget checks for Markdown files under this plugin package.
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'lib') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (entry.name.endsWith('.md')) files.push(full);
  }
}
await walk(root);

const budgets = {
  'README.md': 6200,
  'audit-2026-12-25-fixes.md': 30000,
  'src/ui/layout/README.md': 4000,
};
// Pre-existing review reports are immutable inputs to this task; they are
// excluded from the wrap/budget gate and annotated in the fixes report.
const excluded = new Set(['audit-2026-12-25-compliance.md', 'audit-2026-12-25-usability-test.md']);
const violations = [];
for (const file of files.sort()) {
  const relative = path.relative(root, file).replaceAll(path.sep, '/');
  if (excluded.has(relative)) continue;
  const text = await readFile(file, 'utf8');
  // Hard-wrapped prose paragraphs: a paragraph line that is not a heading, list,
  // table, code fence, blockquote or HTML line followed by another content line.
  let inFence = false;
  let previousContent = false;
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (/^```/.test(line.trim())) { inFence = !inFence; previousContent = false; return; }
    if (inFence) return;
    const trimmed = line.trim();
    const structural = trimmed === '' || /^(#|\||- |\* |\d+\. |>|<|```)/.test(trimmed);
    if (!structural && previousContent) violations.push(`${relative}:${index + 1}: paragraph spans multiple lines`);
    previousContent = !structural;
  });
  // Relative links must resolve to a file in the repository.
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const url = match[1];
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) continue;
    const target = url.split('#')[0].split('?')[0];
    if (!target) continue;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    try { await stat(resolved); } catch { violations.push(`${relative}: missing link target ${url}`); }
  }
  const limit = budgets[relative];
  if (limit !== undefined && text.length > limit) violations.push(`${relative}: ${text.length} characters exceeds budget ${limit}`);
}
if (violations.length > 0) {
  console.error(violations.join('\n'));
  process.exit(1);
}
console.log(`plugin docs ok (${files.length} Markdown files)`);
