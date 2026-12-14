import { describe, expect, it } from 'vitest'
import { checkCredentialStorage } from './verify-matter-credential-storage.ts'

const FILE = 'packages/identity/identity/src/index.ts'

describe('verify-matter-credential-storage', () => {
  it('accepts a hash call', () => {
    const source = 'const row = { tokenHash: hashToken(secret), passwordHash: passwords.hash(password) }\n'
    expect(checkCredentialStorage(FILE, source)).toEqual([])
  })

  it('accepts a shorthand binding', () => {
    const source = ['const tokenHash = hashToken(secret)', 'const row = { tokenHash }', ''].join('\n')
    expect(checkCredentialStorage(FILE, source)).toEqual([])
  })

  it('rejects a plaintext secret stored under the hash field', () => {
    const source = 'const row = { tokenHash: secret }\n'
    const errors = checkCredentialStorage(FILE, source)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('hash it first')
  })

  it('rejects a plaintext password stored under the hash field', () => {
    const source = 'const row = { passwordHash: password }\n'
    expect(checkCredentialStorage(FILE, source).join('\n')).toContain('passwordHash')
  })

  it('ignores prose', () => {
    const source = '/** Never store `tokenHash: secret`. */\nexport const NOTE = 1\n'
    expect(checkCredentialStorage(FILE, source)).toEqual([])
  })
})
