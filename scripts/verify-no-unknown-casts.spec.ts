import { describe, expect, it } from 'vitest'
import { findUnknownCasts } from './verify-no-unknown-casts.ts'

describe('verify-no-unknown-casts', () => {
  it('rejects as unknown', () => {
    expect(findUnknownCasts('a.ts', 'const x = value as unknown as string\n')[0]).toContain('cast to unknown')
  })

  it('rejects angle-bracket unknown assertions', () => {
    expect(findUnknownCasts('a.ts', 'const x = <unknown>value\n')[0]).toContain('cast to unknown')
  })

  it('allows concrete casts', () => {
    expect(findUnknownCasts('a.ts', 'const x = value as string\n')).toEqual([])
  })
})
