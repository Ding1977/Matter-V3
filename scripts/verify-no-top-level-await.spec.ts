import { describe, expect, it } from 'vitest'
import { findTopLevelAwaits } from './verify-no-top-level-await.ts'

describe('verify-no-top-level-await', () => {
  it('rejects a module-scope await', () => {
    expect(findTopLevelAwaits('a.ts', 'await main()\n')[0]).toContain('module-scope await')
  })

  it('allows await inside an async function', () => {
    expect(findTopLevelAwaits('a.ts', 'async function f() { await main() }\n')).toEqual([])
  })

  it('rejects await in a top-level block', () => {
    expect(findTopLevelAwaits('a.ts', 'if (x) { await main() }\n')[0]).toContain('module-scope await')
  })
})
