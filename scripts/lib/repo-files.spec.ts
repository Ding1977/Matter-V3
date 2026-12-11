import { describe, expect, it } from 'vitest'
import { globToRegExp, matchGlob } from './repo-files.ts'

describe('repo-files globs', () => {
  it('matches recursive Markdown patterns', () => {
    expect(matchGlob('docs/a/b.md', 'docs/**/*.md')).toBe(true)
    expect(matchGlob('docs/a.md', 'docs/**/*.md')).toBe(true)
    expect(matchGlob('docs/a.md', 'docs/*.md')).toBe(true)
    expect(matchGlob('docs/a/b.md', 'docs/*.md')).toBe(false)
  })

  it('anchors the whole path', () => {
    expect(globToRegExp('docs/*.md').test('x/docs/a.md')).toBe(false)
  })

  it('escapes regular-expression metacharacters', () => {
    expect(matchGlob('docs/a+b.md', 'docs/a+b.md')).toBe(true)
  })
})
