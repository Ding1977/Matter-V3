import { describe, expect, it } from 'vitest'
import { satisfies } from './verify-node-compat.ts'

describe('verify-node-compat', () => {
  it('accepts a version inside the range', () => {
    expect(satisfies('24.20.0', '>=24.0.0 <25.0.0')).toBe(true)
  })

  it('rejects a version outside the range', () => {
    expect(satisfies('22.0.0', '>=24.0.0 <25.0.0')).toBe(false)
    expect(satisfies('25.0.0', '>=24.0.0 <25.0.0')).toBe(false)
  })

  it('supports exact and partial comparators', () => {
    expect(satisfies('24.20.0', '=24.20.0')).toBe(true)
    expect(satisfies('24.20.0', '>=24')).toBe(true)
  })
})
