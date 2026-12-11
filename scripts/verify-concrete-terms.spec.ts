import { describe, expect, it } from 'vitest'
import { findTerms } from './verify-concrete-terms.ts'

describe('verify-concrete-terms', () => {
  it('finds blocked terms case-insensitively', () => {
    expect(findTerms('Some Provenance here', ['provenance'])).toEqual(['provenance'])
  })

  it('returns nothing when no term matches', () => {
    expect(findTerms('concrete prose', ['provenance', 'stuff'])).toEqual([])
  })
})
