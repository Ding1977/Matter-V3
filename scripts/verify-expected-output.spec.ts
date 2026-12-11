import { describe, expect, it } from 'vitest'
import { compareOutput } from './verify-expected-output.ts'

describe('verify-expected-output', () => {
  it('accepts equal output ignoring trailing whitespace', () => {
    expect(compareOutput('a\n', 'a\r\n')).toEqual([])
  })

  it('rejects different output', () => {
    expect(compareOutput('a', 'b')).toEqual(['scenario output differs from the expected file'])
  })
})
