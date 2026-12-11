import { describe, expect, it } from 'vitest'
import { findBareCommits } from './verify-repository-references.ts'

describe('verify-repository-references', () => {
  it('rejects a bare hexadecimal commit', () => {
    expect(findBareCommits('built in 0ef35be4 today')).toEqual(['0ef35be4'])
  })

  it('allows tags and decimal-only identifiers', () => {
    expect(findBareCommits('tag v0.2.3-alpha.4, build 12345678')).toEqual([])
  })

  it('ignores identifiers inside URLs', () => {
    expect(findBareCommits('https://github.com/x/y/commit/0ef35be4')).toEqual([])
  })
})
