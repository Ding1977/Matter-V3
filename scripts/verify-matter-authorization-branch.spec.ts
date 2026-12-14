import { describe, expect, it } from 'vitest'
import { checkAuthorizationBranch } from './verify-matter-authorization-branch.ts'

const FILE = 'packages/identity/authorize/src/matrix.ts'

describe('verify-matter-authorization-branch', () => {
  it('accepts a role-only decision', () => {
    const source = [
      'export function decide(input: { role: "member" }): boolean {',
      '  return input.role === "member"',
      '}',
      '',
    ].join('\n')
    expect(checkAuthorizationBranch(FILE, source)).toEqual([])
  })

  it('accepts prose that mentions the member kind', () => {
    const source = [
      '/** Human and agent share every cell; member kind never reaches a decision. */',
      'export const NOTE = 1',
      '',
    ].join('\n')
    expect(checkAuthorizationBranch(FILE, source)).toEqual([])
  })

  it('rejects reading a member-kind field', () => {
    const source = 'export const allowed = actor.memberKind === "agent"\n'
    const errors = checkAuthorizationBranch(FILE, source)
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.join('\n')).toContain('member-kind axis')
  })

  it('rejects comparing against a kind literal', () => {
    const source = 'export const allowed = kind === "agent"\n'
    const errors = checkAuthorizationBranch(FILE, source)
    expect(errors.join('\n')).toContain('use the role matrix')
  })

  it('rejects a snake_case database column', () => {
    const source = 'export const row = { member_kind: "agent" }\n'
    const errors = checkAuthorizationBranch(FILE, source)
    expect(errors.length).toBeGreaterThan(0)
  })
})
