import { describe, expect, it } from 'vitest'
import { compareBuiltOutput } from './verify-built-bin-smoke.ts'

describe('verify-built-bin-smoke', () => {
  it('accepts matching output ignoring trailing whitespace', () => {
    expect(compareBuiltOutput('built-ok\n', 'built-ok\r\n')).toEqual([])
  })

  it('rejects different output', () => {
    expect(compareBuiltOutput('built-ok', 'other')[0]).toContain('differs')
  })
})
