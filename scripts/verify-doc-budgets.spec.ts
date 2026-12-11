import { describe, expect, it } from 'vitest'
import { countUnits, evaluateBudgets } from './verify-doc-budgets.ts'

describe('verify-doc-budgets', () => {
  it('counts CJK code points and non-CJK tokens', () => {
    expect(countUnits('门禁 OK\n')).toBe(3)
    expect(countUnits('one two 三\n')).toBe(3)
  })

  it('passes at or under the ceiling', () => {
    const result = evaluateBudgets({ 'a.md': 3 }, () => '门禁 OK\n')
    expect(result.violations).toEqual([])
    expect(result.rows[0]).toMatch(/^OK/)
  })

  it('rejects an over-budget file', () => {
    expect(evaluateBudgets({ 'a.md': 1 }, () => '门禁\n').violations).toEqual(['a.md: 2 > 1'])
  })

  it('rejects a missing budgeted file', () => {
    expect(evaluateBudgets({ 'a.md': 10 }, () => null).violations).toEqual(['a.md: missing budgeted file'])
  })

  it('rejects an invalid ceiling', () => {
    expect(evaluateBudgets({ 'a.md': 0 }, () => 'x').violations).toEqual([
      'a.md: ceiling must be a positive integer, got 0',
    ])
  })
})
