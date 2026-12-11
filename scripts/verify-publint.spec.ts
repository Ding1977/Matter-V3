import { describe, expect, it } from 'vitest'
import { summarizePublint } from './verify-publint.ts'

describe('verify-publint', () => {
  it('returns no lines for a passing run', () => {
    expect(summarizePublint('anything', 0)).toEqual([])
  })

  it('keeps actionable lines for a failed run', () => {
    expect(summarizePublint('Error: bad export\nWarning: missing types\nother', 1)).toEqual([
      'Error: bad export',
      'Warning: missing types',
    ])
  })
})
