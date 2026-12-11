import { describe, expect, it } from 'vitest'
import { buildSite, escapeHtml, renderPage, resolveDocLink, slugify } from './site.ts'

describe('site', () => {
  it('escapes HTML metacharacters', () => {
    expect(escapeHtml('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;')
  })

  it('slugifies headings', () => {
    expect(slugify('Hello, World!')).toBe('hello-world')
  })

  it('renders the first H1 as the page title', () => {
    const page = renderPage('docs/a.md', '# Title\n\nBody\n')
    expect(page.title).toBe('Title')
    expect(page.html).toContain('<title>Title</title>')
    expect(page.html).toContain('<h1 id="title">Title</h1>')
  })

  it('rewrites relative Markdown links to site paths', () => {
    const page = renderPage('docs/a.md', '# A\n\n[b](./b.md#top)\n')
    expect(page.html).toContain('href="/docs/b.html#top"')
  })

  it('keeps external links untouched', () => {
    const page = renderPage('docs/a.md', '# A\n\n[b](https://example.com/b.md)\n')
    expect(page.html).toContain('href="https://example.com/b.md"')
  })

  it('resolves parent-relative links', () => {
    expect(resolveDocLink('docs/sub/a.md', '../b.md')).toEqual({ target: 'docs/b.md', fragment: '' })
  })

  it('indexes every page exactly once', () => {
    const { index } = buildSite([
      { source: 'docs/a.md', text: '# A\n' },
      { source: 'docs/b.md', text: '# B\n' },
    ])
    expect(index.split('href="/docs/a.html"').length - 1).toBe(1)
    expect(index.split('href="/docs/b.html"').length - 1).toBe(1)
  })
})
