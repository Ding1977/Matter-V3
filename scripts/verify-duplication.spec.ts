import { describe, expect, it } from 'vitest'
import { findClones, tokenize, type TokenFile } from './verify-duplication.ts'

function cloneOf(source: string): TokenFile[] {
  const { tokens, lines } = tokenize(source)
  return [{ file: 'a.ts', tokens, lines }, { file: 'b.ts', tokens, lines }]
}

describe('verify-duplication', () => {
  it('ignores comments and keeps string literals distinct', () => {
    expect(tokenize('// note\nconst a = "x"')).toEqual({ tokens: ['const', 'a', '=', '"x"'], lines: [2, 2, 2, 2] })
  })

  it('accepts files without shared windows', () => {
    expect(findClones(cloneOf('const a = 1\n'), 10)).toEqual([])
  })

  it('reports a cross-file clone', () => {
    const body = [
      'export function demo(values: string[]): string[] {',
      '  const out: string[] = []',
      '  for (const value of values) {',
      '    out.push(value)',
      '  }',
      '  return out',
      '}',
    ].join('\n')
    const errors = findClones(cloneOf(body), 20)
    expect(errors[0]).toContain('duplicates')
  })

  it('requires the configured minimum distinct lines', () => {
    const oneLine = 'const a = 1, b = 2, c = 3, d = 4, e = 5, f = 6\n'
    expect(findClones(cloneOf(oneLine), 10, 6)).toEqual([])
  })
})
