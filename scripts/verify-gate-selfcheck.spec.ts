import { describe, expect, it } from 'vitest'
import { missingSpecs } from './verify-gate-selfcheck.ts'

describe('verify-gate-selfcheck', () => {
  it('reports a verifier without a sibling spec', () => {
    expect(missingSpecs(['scripts/verify-does-not-exist.ts'])).toEqual(['scripts/verify-does-not-exist.ts'])
  })

  it('accepts an existing verifier and spec pair', () => {
    expect(missingSpecs(['scripts/verify-md-links.ts'])).toEqual([])
  })
})
