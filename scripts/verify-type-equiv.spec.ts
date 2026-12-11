import { describe, expect, it } from 'vitest'
import { checkTypeEquiv, extractTypeEquiv, normalizeDeclaration } from './verify-type-equiv.ts'

describe('verify-type-equiv', () => {
  it('extracts a pasted declaration and its directive', () => {
    const text = '# T\n\n```ts type-equiv\n// from: src/a.ts#Mode\nexport type Mode = \'a\' | \'b\'\n```\n'
    expect(extractTypeEquiv(text)).toEqual([
      { line: 4, from: 'src/a.ts#Mode', body: "export type Mode = 'a' | 'b'" },
    ])
  })

  it('normalizes whitespace and trailing semicolons', () => {
    expect(normalizeDeclaration('export type Mode =   \'a\' | \'b\';')).toBe("export type Mode='a'|'b'")
  })

  it('accepts a matching declaration', () => {
    const fence = { line: 1, from: 'src/a.ts#Mode', body: "export type Mode = 'a' | 'b'" }
    expect(checkTypeEquiv(fence, () => "export type Mode = 'a' | 'b'\n")).toEqual([])
  })

  it('rejects a drifted declaration', () => {
    const fence = { line: 1, from: 'src/a.ts#Mode', body: "export type Mode = 'a'" }
    expect(checkTypeEquiv(fence, () => "export type Mode = 'a' | 'b'\n")[0]).toContain('differs')
  })

  it('rejects a missing directive or source', () => {
    expect(checkTypeEquiv({ line: 1, from: '', body: 'x' }, () => null)[0]).toContain('missing // from:')
    expect(checkTypeEquiv({ line: 1, from: 'src/a.ts#Mode', body: 'x' }, () => null)[0]).toContain('not found')
  })
})
