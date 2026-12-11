import { describe, expect, it } from 'vitest'
import { buildSite, resolveDocLink, slugify } from './lib/site.ts'
import { checkSite } from './verify-docs-site-build.ts'

const sources = [
  { source: 'docs/AGENTS.md', text: '# Index\n\nSee [arch](./architecture.md).\n' },
  { source: 'docs/architecture.md', text: '# Architecture\n\nBody.\n' },
]

describe('verify-docs-site-build', () => {
  it('derives heading slugs', () => {
    expect(slugify('Hello, World!')).toBe('hello-world')
  })

  it('resolves relative Markdown links', () => {
    expect(resolveDocLink('docs/AGENTS.md', './architecture.md#top')).toEqual({
      target: 'docs/architecture.md',
      fragment: '#top',
    })
  })

  it('ignores external links', () => {
    expect(resolveDocLink('docs/AGENTS.md', 'https://example.com/x.md')).toBeNull()
  })

  it('accepts a complete site', () => {
    const { pages, index } = buildSite(sources)
    expect(checkSite(sources, pages, index)).toEqual([])
  })

  it('rejects a missing page', () => {
    const { pages, index } = buildSite(sources)
    expect(checkSite(sources, pages.slice(0, 1), index)[0]).toContain('no generated page')
  })

  it('rejects a link to an unknown document', () => {
    const broken = [{ source: 'docs/AGENTS.md', text: '# Index\n\n[gone](./gone.md)\n' }]
    const { pages, index } = buildSite(broken)
    expect(checkSite(broken, pages, index)[0]).toContain('points at missing')
  })

  it('rejects a page missing from the index', () => {
    const { pages } = buildSite(sources)
    expect(checkSite(sources, pages, '<html></html>')[0]).toContain('missing from the site index')
  })
})
