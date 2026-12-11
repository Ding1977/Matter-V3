import { describe, expect, it } from 'vitest'
import { findThemeAttributes } from './verify-theme-attributes.ts'

describe('verify-theme-attributes', () => {
  it('rejects a hardcoded data-theme attribute', () => {
    expect(findThemeAttributes('<div data-theme="dark" />')).toEqual(['data-theme='])
  })

  it('rejects a theme selector', () => {
    expect(findThemeAttributes('[data-theme="dark"] .x {}')).toEqual(['data-theme='])
  })

  it('accepts token-based theming', () => {
    expect(findThemeAttributes('var(--color-ink)')).toEqual([])
  })
})
