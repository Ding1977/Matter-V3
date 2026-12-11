import { describe, expect, it } from 'vitest'
import { findDirectCompilerPaths } from './verify-typescript-compiler.ts'

describe('verify-typescript-compiler', () => {
  it('rejects a direct compiler path', () => {
    expect(findDirectCompilerPaths('a.ts', "'typescript/bin/tsc'")).toEqual(['typescript/bin/tsc'])
  })

  it('allows the wrapper', () => {
    expect(findDirectCompilerPaths('scripts/lib/tsc.ts', "'typescript/bin/tsc'")).toEqual([])
  })

  it('allows code without a compiler path', () => {
    expect(findDirectCompilerPaths('a.ts', 'tscArgs([])')).toEqual([])
  })
})
