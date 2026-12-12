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

  it('rejects credential shapes in file content', () => {
    expect(checkText('a.ts', 'const key = "ghp_0123456789abcdefghijklmnopqrstuvwxyz"')).toHaveLength(1)
    expect(checkText('a.ts', 'token: github_pat_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV')).toHaveLength(1)
    expect(checkText('a.ts', 'aws = "AKIAIOSFODNN7EXAMPLE"')).toHaveLength(1)
    expect(checkText('a.ts', 'slack = "xoxb-1234567890-abcdefghij"')).toHaveLength(1)
    expect(checkText('a.ts', 'stripe = "sk_live_0123456789abcdef"')).toHaveLength(1)
    expect(checkText('a.ts', '-----BEGIN OPENSSH PRIVATE KEY-----')).toHaveLength(1)
  })

  it('reports the line of a leak', () => {
    expect(checkText('a.ts', 'clean\nconst k = "AKIAIOSFODNN7EXAMPLE"\n')).toEqual([
      'a.ts:2: AWS access key committed',
    ])
  })

  it('leaves environment lookups and placeholders alone', () => {
    expect(checkText('a.ts', 'process.env.COMMAND_CODE_API_KEY')).toEqual([])
    expect(checkText('a.ts', 'const example = "sk-short"')).toEqual([])
    expect(checkText('a.ts', 'const header = "Bearer <token>"')).toEqual([])
  })
})
