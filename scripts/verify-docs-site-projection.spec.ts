import { describe, expect, it } from 'vitest'
import { buildSite } from './lib/site.ts'
import { checkProjection } from './verify-docs-site-projection.ts'

const sources = [
  { source: 'docs/AGENTS.md', text: '# Index\n\nBody.\n' },
  { source: 'docs/architecture.md', text: '# Architecture\n\nBody.\n' },
]

function projected(): Map<string, string> {
  const { pages } = buildSite(sources)
  return new Map(pages.map(page => [page.output, page.html]))
}

describe('verify-docs-site-projection', () => {
  it('accepts a faithful projection', () => {
    const { index } = buildSite(sources)
    expect(checkProjection(sources, projected(), index)).toEqual([])
  })

  it('rejects a page whose title drifted from its H1', () => {
    const outputs = projected()
    outputs.set('AGENTS.html', '<html><head><title>Wrong</title></head></html>')
    expect(checkProjection(sources, outputs, '')[0]).toContain('title does not project its H1')
  })

  it('rejects an orphan page', () => {
    const outputs = projected()
    outputs.set('stray.html', '<html></html>')
    const { index } = buildSite(sources)
    expect(checkProjection(sources, outputs, index)[0]).toContain('has no docs source')
  })

  it('rejects duplicate anchors', () => {
    const outputs = projected()
    outputs.set('AGENTS.html', '<html><head><title>Index</title></head><body id="a"><p id="a">x</p></body></html>')
    const { index } = buildSite(sources)
    expect(checkProjection(sources, outputs, index)[0]).toContain('duplicate anchor a')
  })

  it('rejects an index that links a page twice', () => {
    const outputs = projected()
    const index = '<a href="/docs/AGENTS.html"></a><a href="/docs/AGENTS.html"></a><a href="/docs/architecture.html"></a>'
    expect(checkProjection(sources, outputs, index)[0]).toContain('links it 2 time(s)')
  })
})
