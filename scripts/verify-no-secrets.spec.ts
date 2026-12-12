import { describe, expect, it } from 'vitest'
import { checkPath, checkText } from './verify-no-secrets.ts'

describe('verify-no-secrets', () => {
  it('rejects credential files that must stay untracked', () => {
    expect(checkPath('.env')).toHaveLength(1)
    expect(checkPath('profiles/desktop/.env.local')).toHaveLength(1)
    expect(checkPath('auth.json')).toHaveLength(1)
    expect(checkPath('config/credentials.yaml')).toHaveLength(1)
    expect(checkPath('.credentials.yml')).toHaveLength(1)
    expect(checkPath('deploy/id_ed25519')).toHaveLength(1)
  })

  it('allows documented credential templates and source files', () => {
    expect(checkPath('.env.example')).toEqual([])
    expect(checkPath('.env.sample')).toEqual([])
    expect(checkPath('src/credentials.ts')).toEqual([])
    expect(checkPath('docs/authentication.md')).toEqual([])
  })

  // Fixtures are assembled at runtime so this file never holds a token shape itself.
  const github = `ghp_${'a'.repeat(36)}`
  const githubPat = `github_pat_${'a'.repeat(40)}`
  const aws = `AKIA${'A'.repeat(16)}`
  const slack = `xoxb-${'1'.repeat(12)}`
  const stripe = `sk_live_${'a'.repeat(16)}`
  const pem = `-----BEGIN ${'OPENSSH PRIVATE KEY'}-----`

  it('rejects credential shapes in file content', () => {
    expect(checkText('a.ts', `const key = "${github}"`)).toHaveLength(1)
    expect(checkText('a.ts', `token: ${githubPat}`)).toHaveLength(1)
    expect(checkText('a.ts', `aws = "${aws}"`)).toHaveLength(1)
    expect(checkText('a.ts', `slack = "${slack}"`)).toHaveLength(1)
    expect(checkText('a.ts', `stripe = "${stripe}"`)).toHaveLength(1)
    expect(checkText('a.ts', pem)).toHaveLength(1)
  })

  it('reports the line of a leak', () => {
    expect(checkText('a.ts', `clean\nconst k = "${aws}"\n`)).toEqual([
      'a.ts:2: AWS access key committed',
    ])
  })

  it('leaves environment lookups and placeholders alone', () => {
    expect(checkText('a.ts', 'process.env.COMMAND_CODE_API_KEY')).toEqual([])
    expect(checkText('a.ts', 'const example = "sk-short"')).toEqual([])
    expect(checkText('a.ts', 'const header = "Bearer <token>"')).toEqual([])
  })
})
