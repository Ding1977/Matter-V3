import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { parseMarkdown } from './lib/markdown.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'
import { escapeHtml, firstHeading, outputPath, type SiteSource } from './lib/site.ts'

const GATE = 'verify-docs-site-projection'
const OUT = process.env.DOCS_SITE_OUT ?? 'dist/site'

/** Projection checks: titles, anchors, index coverage, and orphan pages. */
export function checkProjection(sources: SiteSource[], outputs: Map<string, string>, index: string): string[] {
  const errors: string[] = []
  const expected = new Set(sources.map(source => outputPath(source.source)))
  for (const source of sources) {
    const target = outputPath(source.source)
    const html = outputs.get(target)
    if (html === undefined) {
      errors.push(`${source.source}: projected page ${target} is missing`)
      continue
    }
    const heading = firstHeading(parseMarkdown(source.text))
    const fallback = source.source.split('/').at(-1)?.replace(/\.md$/, '') ?? source.source
    const title = escapeHtml(heading ?? fallback)
    if (!html.includes(`<title>${title}</title>`)) errors.push(`${source.source}: title does not project its H1`)
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
    const seen = new Set<string>()
    for (const id of ids) {
      if (seen.has(id)) errors.push(`${source.source}: duplicate anchor ${id}`)
      seen.add(id)
    }
    const href = `/docs/${target}`
    const occurrences = index.split(`href="${href}"`).length - 1
    if (occurrences !== 1) errors.push(`${source.source}: index links it ${occurrences} time(s)`)
  }
  for (const target of outputs.keys()) {
    if (!expected.has(target)) errors.push(`${target}: projected page has no docs source`)
  }
  return errors
}

/** Read every generated page under the site's docs directory. */
function readOutputs(outRoot: string): Map<string, string> {
  const outputs = new Map<string, string>()
  const dir = join(outRoot, 'docs')
  if (!existsSync(dir)) return outputs
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      const rel = prefix === '' ? entry : `${prefix}/${entry}`
      if (statSync(path).isDirectory()) walk(path, rel)
      else if (entry.endsWith('.html')) outputs.set(rel, readFileSync(path, 'utf8'))
    }
  }
  walk(dir, '')
  return outputs
}

/** Run the gate. */
export function run(): never {
  const outRoot = join(root, OUT)
  if (!existsSync(join(outRoot, 'index.html'))) {
    console.error(`${GATE}: ${OUT}/index.html absent; docs site projection skipped`)
    process.exit(2)
  }
  const sources: SiteSource[] = uniqueRepoFiles(['docs/**/*.md'])
    .map(source => ({ source, text: readFileSync(join(root, source), 'utf8') }))
  if (sources.length === 0) {
    console.error(`${GATE}: no docs Markdown; docs site projection skipped`)
    process.exit(2)
  }
  const outputs = readOutputs(outRoot)
  const index = readFileSync(join(outRoot, 'index.html'), 'utf8')
  return report(GATE, checkProjection(sources, outputs, index))
}

if (isMain(import.meta.url)) run()
