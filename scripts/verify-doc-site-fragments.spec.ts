import { describe, expect, it } from 'vitest'
import { checkDocSite } from './verify-doc-site-fragments.ts'

const valid = {
  pages: { '/guide': ['intro'], '/reference': ['api'] },
  links: [{ from: '/guide', to: '/reference#api' }],
}

describe('verify-doc-site-fragments', () => {
  it('accepts declared fragments and links', () => {
    expect(checkDocSite(valid)).toEqual([])
  })

  it('rejects an undeclared page', () => {
    expect(checkDocSite({ pages: valid.pages, links: [{ from: '/guide', to: '/missing#api' }] })[0]).toContain('not a declared page')
  })

  it('rejects an undeclared fragment', () => {
    expect(checkDocSite({ pages: valid.pages, links: [{ from: '/guide', to: '/reference#nope' }] })[0]).toContain('not declared')
  })

  it('rejects duplicate fragments', () => {
    expect(checkDocSite({ pages: { '/guide': ['intro', 'intro'] }, links: [] })[0]).toContain('duplicate fragment')
  })

  it('rejects a page path without a leading slash', () => {
    expect(checkDocSite({ pages: { guide: ['intro'] }, links: [] })[0]).toContain('must start with')
  })

  it('ignores external links', () => {
    expect(checkDocSite({ pages: valid.pages, links: [{ from: '/guide', to: 'https://example.com' }] })).toEqual([])
  })
})
