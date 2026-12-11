import { describe, expect, it } from 'vitest'
import { findNestedTernaries } from './verify-no-nested-ternary.ts'

describe('verify-no-nested-ternary', () => {
  it('rejects a ternary inside a branch', () => {
    expect(findNestedTernaries('a.ts', 'const x = a ? b : c ? d : e\n')[0]).toContain('nested ternary')
  })

  it('allows a single ternary', () => {
    expect(findNestedTernaries('a.ts', 'const x = a ? b : c\n')).toEqual([])
  })

  it('allows ternaries in separate statements', () => {
    expect(findNestedTernaries('a.ts', 'const x = a ? b : c\nconst y = d ? e : f\n')).toEqual([])
  })
})
