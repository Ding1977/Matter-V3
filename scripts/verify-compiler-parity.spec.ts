import { describe, expect, it } from 'vitest'
import { compareCompilerOutputs } from './verify-compiler-parity.ts'

describe('verify-compiler-parity', () => {
  it('accepts identical outputs', () => {
    expect(compareCompilerOutputs('a\nb\n', 'a\r\nb\r\n')).toEqual([])
  })

  it('rejects a differing line', () => {
    expect(compareCompilerOutputs('a\nb\n', 'a\nc\n')[0]).toContain('line 2 differs')
  })

  it('rejects a differing line count', () => {
    expect(compareCompilerOutputs('a\n', 'a\nb\n')[0]).toContain('line count differs')
  })
})
