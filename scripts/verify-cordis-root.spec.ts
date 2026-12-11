import { describe, expect, it } from 'vitest'
import { findCordisRootReads } from './verify-cordis-root.ts'

describe('verify-cordis-root', () => {
  it('rejects a direct root read', () => {
    expect(findCordisRootReads('ctx.root.get("x")\n')).toEqual(['ctx.root'])
  })

  it('rejects a context root read', () => {
    expect(findCordisRootReads('context.root\n')).toEqual(['context.root'])
  })

  it('accepts scoped context reads', () => {
    expect(findCordisRootReads('ctx.scope.get("x")\n')).toEqual([])
  })
})
