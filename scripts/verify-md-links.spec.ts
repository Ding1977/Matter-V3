import { describe, expect, it } from 'vitest'
import { checkLink, collectAnchors, extractLinks } from './verify-md-links.ts'

describe('verify-md-links', () => {
  it('extracts links, images, and definitions', () => {
    const text = '[a](one.md) ![b](two.png)\n\n[ref]: three.md\n'
    expect(extractLinks(text)).toEqual(['one.md', 'two.png', 'three.md'])
  })

  it('computes duplicate-aware GitHub anchors', () => {
    const text = '# Title\n\n## 中文 标题\n\n## Title\n'
    expect(collectAnchors(text)).toEqual(new Set(['title', '中文-标题', 'title-1']))
  })

  it('accepts an existing relative target', () => {
    expect(checkLink('docs/a.md', '../AGENTS.md', () => true)).toBeNull()
  })

  it('rejects a missing relative target', () => {
    expect(checkLink('docs/a.md', 'missing.md', () => false)).toBe('missing target: missing.md')
  })

  it('ignores external URLs', () => {
    expect(checkLink('docs/a.md', 'https://example.com/x', () => false)).toBeNull()
  })

  it('checks anchors against the target document', () => {
    const read = () => '# Title\n'
    expect(checkLink('docs/a.md', 'b.md#title', () => true, read)).toBeNull()
    expect(checkLink('docs/a.md', 'b.md#missing', () => true, read)).toBe('missing anchor #missing: b.md#missing')
  })

  it('accepts a fragment-only link to the current document', () => {
    const read = () => '# Title\n'
    expect(checkLink('docs/a.md', '#title', () => true, read)).toBeNull()
  })
})
