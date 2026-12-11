import { describe, expect, it } from 'vitest'
import { checkLocalePair, flattenLocale } from './verify-locale-metadata.ts'

describe('verify-locale-metadata', () => {
  it('flattens nested locale keys', () => {
    expect([...flattenLocale({ a: 'x', b: { c: 'y' } })]).toEqual([
      ['a', 'x'],
      ['b.c', 'y'],
    ])
  })

  it('accepts matching locales', () => {
    const base = flattenLocale({ a: 'x' })
    expect(checkLocalePair(base, flattenLocale({ a: 'y' }))).toEqual([])
  })

  it('reports missing and extra keys', () => {
    const base = flattenLocale({ a: 'x', b: 'y' })
    const errors = checkLocalePair(base, flattenLocale({ a: 'z', c: 'w' }))
    expect(errors).toContain('missing key b')
    expect(errors).toContain('extra key c')
  })

  it('reports an empty value', () => {
    expect(checkLocalePair(flattenLocale({ a: 'x' }), flattenLocale({ a: '' }))[0]).toContain('empty value')
  })
})
