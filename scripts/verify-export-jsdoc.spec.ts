import { describe, expect, it } from 'vitest'
import { findMissingJsdoc } from './verify-export-jsdoc.ts'

describe('verify-export-jsdoc', () => {
  it('accepts a documented export', () => {
    expect(findMissingJsdoc('a.ts', '/** Does a thing. */\nexport function f() {}\n')).toEqual([])
  })

  it('rejects an undocumented export', () => {
    expect(findMissingJsdoc('a.ts', 'export function f() {}\n')[0]).toContain('needs JSDoc')
  })

  it('ignores non-exported declarations and re-exports', () => {
    expect(findMissingJsdoc('a.ts', 'function f() {}\nexport { f }\n')).toEqual([])
  })
})
