import { describe, expect, it } from 'vitest'
import { findDisallowedLinks } from './verify-public-repository-links.ts'

describe('verify-public-repository-links', () => {
  it('allows the official organization', () => {
    expect(findDisallowedLinks('https://github.com/deepseek-ai/deepseek-harness')).toEqual([])
  })

  it('rejects another organization', () => {
    expect(findDisallowedLinks('https://github.com/other/repo')).toEqual(['https://github.com/other'])
  })

  it('rejects raw links outside the organization', () => {
    expect(findDisallowedLinks('https://raw.githubusercontent.com/other/repo/main/x')).toHaveLength(1)
  })
})
