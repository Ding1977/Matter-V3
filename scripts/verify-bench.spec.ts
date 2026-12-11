import { describe, expect, it } from 'vitest'
import { checkBudget } from './verify-bench.ts'

const budget = { maxMs: 100, minIterations: 10 }

describe('verify-bench', () => {
  it('accepts a measurement inside budget', () => {
    expect(checkBudget({ name: 'x', ms: 50, iterations: 10 }, budget)).toEqual([])
  })

  it('rejects a slow measurement', () => {
    expect(checkBudget({ name: 'x', ms: 101, iterations: 10 }, budget)[0]).toContain('> 100ms')
  })

  it('rejects too few iterations', () => {
    expect(checkBudget({ name: 'x', ms: 50, iterations: 9 }, budget)[0]).toContain('iterations')
  })
})
