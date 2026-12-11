import { describe, expect, it } from 'vitest'
import { checkStalePolicy } from './verify-stale-pull-requests.ts'

const valid = { staleAfterDays: 14, closeAfterDays: 30, exemptLabels: ['pinned', 'security'] }

describe('verify-stale-pull-requests', () => {
  it('accepts a valid policy', () => {
    expect(checkStalePolicy(valid)).toEqual([])
  })

  it('rejects stale >= close', () => {
    expect(checkStalePolicy({ ...valid, staleAfterDays: 30 })[0]).toContain('smaller than')
  })

  it('rejects duplicate exempt labels', () => {
    expect(checkStalePolicy({ ...valid, exemptLabels: ['pinned', 'pinned'] })[0]).toContain('unique')
  })

  it('rejects non-kebab labels', () => {
    expect(checkStalePolicy({ ...valid, exemptLabels: ['Not Kebab'] })[0]).toContain('kebab-case')
  })
})
