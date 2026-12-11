import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'
import { parseMarkdown, visitMarkdown } from './lib/markdown.ts'
import { buildSite, resolveDocLink, type SitePage, type SiteSource } from './lib/site.ts'

const GATE = 'verify-docs-site-build'
const OUT = process.env.DOCS_SITE_OUT ?? 'dist/site'

/** Structural checks over one generated site. */
export function checkSite(sources: SiteSource[], pages: SitePage[], index: string): string[] {
  const errors: string[] = []
  const expected = new Set(sources.map(source => source.source))
  const produced = new Set(pages.map(page => page.output))
  if (produced.size !== pages.length) errors.push('duplicate output paths in the generated site')
  for (const source of sources) {
    if (!produced.has(source.source.replace(/^docs\//, '').replace(/\.md$/, '.html'))) {
      errors.push(`${source.source}: no generated page`)
    }
  }
  for (const page of pages) {
    if (!page.html.startsWith('<!doctype html>')) errors.push(`${page.source}: output is not an HTML document`)
    if (!/<main>[\s\S]*\S[\s\S]*<\/main>/.test(page.html)) errors.push(`${page.source}: output has an empty body`)
    const tree = parseMarkdown(page.source === '' ? '' : sources.find(source => source.source === page.source)?.text ?? '')
    visitMarkdown(tree, node => {
      if (node.type !== 'link') return
      const resolved = resolveDocLink(page.source, node.url)
      if (resolved === null || !resolved.target.startsWith('docs/')) return
      if (!expected.has(resolved.target)) {
        errors.push(`${page.source}: link ${node.url} points at missing ${resolved.target}`)
      }
    })
  }
  for (const source of sources) {
    if (!index.includes(`/docs/${source.source.replace(/^docs\//, '').replace(/\.md$/, '.html')}`)) {
      errors.push(`${source.source}: missing from the site index`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const sources = uniqueRepoFiles(['docs/**/*.md'])
  if (sources.length === 0) {
    console.error(`${GATE}: no docs Markdown; docs site lane skipped`)
    process.exit(2)
  }
  const corpus: SiteSource[] = sources.map(source => ({
    source,
    text: readFileSync(join(root, source), 'utf8'),
  }))
  const { pages, index } = buildSite(corpus)
  const outRoot = join(root, OUT)
  rmSync(outRoot, { recursive: true, force: true })
  for (const page of pages) {
    const file = join(outRoot, 'docs', page.output)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, page.html)
  }
  writeFileSync(join(outRoot, 'index.html'), index)
  return report(GATE, checkSite(corpus, pages, index))
}

if (isMain(import.meta.url)) run()
