import { describe, expect, it } from 'vitest'
import { checkOwnership, extractConfigKeys } from './verify-config-source-ownership.ts'

describe('verify-config-source-ownership', () => {
  it('extracts config.get and ctx.config reads', () => {
    expect(extractConfigKeys("config.get('a')\nctx.config['b']\n")).toEqual(['a', 'b'])
  })

  it('accepts keys with owners', () => {
    expect(checkOwnership(['a'], { a: 'owner' })).toEqual([])
  })

  it('rejects an unowned key', () => {
    expect(checkOwnership(['missing'], {})[0]).toContain('no declared owner')
  })

  it('rejects an empty owner', () => {
    expect(checkOwnership(['a'], { a: '  ' })[0]).toContain('empty owner')
  })
})
