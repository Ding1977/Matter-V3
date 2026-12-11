import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkKeywords } from './verify-package-keywords.ts'

const pkg: PackageInfo = { dir: '/p/a', rel: 'a', manifest: { name: '@demo/a', private: false, keywords: ['demo', 'fixture'] } }

describe('verify-package-keywords', () => {
  it('accepts lowercase keywords', () => {
    expect(checkKeywords(pkg)).toEqual([])
  })

  it('rejects an empty list', () => {
    expect(checkKeywords({ ...pkg, manifest: { ...pkg.manifest, keywords: [] } })[0]).toContain('needs keywords')
  })

  it('rejects an invalid keyword', () => {
    expect(checkKeywords({ ...pkg, manifest: { ...pkg.manifest, keywords: ['Demo'] } })[0]).toContain('lowercase kebab-case')
  })

  it('rejects duplicates', () => {
    expect(checkKeywords({ ...pkg, manifest: { ...pkg.manifest, keywords: ['demo', 'demo'] } })[0]).toContain('duplicate keyword')
  })
})
