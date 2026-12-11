import { describe, expect, it } from 'vitest'
import { findBareDispatches } from './verify-no-bare-dispatcher.ts'

describe('verify-no-bare-dispatcher', () => {
  it('rejects a bare dispatch call', () => {
    expect(findBareDispatches('a.ts', 'dispatch(request)\n')[0]).toContain('bare dispatch')
  })

  it('accepts a proxy-aware receiver', () => {
    expect(findBareDispatches('a.ts', 'ctx.dispatch(request)\n')).toEqual([])
  })

  it('accepts a differently named function', () => {
    expect(findBareDispatches('a.ts', 'dispatchSafe(request)\n')).toEqual([])
  })
})
