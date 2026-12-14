import { describe, expect, it } from 'vitest'
import { checkRevocation } from './verify-matter-revocation.ts'

const FILE = 'packages/identity/identity/src/index.ts'

/** One service object with the three mutators, each optionally invalidating. */
function service(body: string): string {
  return ['const service = {', `  setRole(input) { ${body} },`, '}', ''].join('\n')
}

describe('verify-matter-revocation', () => {
  it('accepts a mutator that invalidates', () => {
    expect(checkRevocation(FILE, service('tx.workspaces.upsertMember(input); memberships?.invalidate(input.userId)'))).toEqual([])
  })

  it('rejects a mutator that forgets to invalidate', () => {
    const errors = checkRevocation(FILE, service('tx.workspaces.upsertMember(input)'))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('without calling invalidate()')
  })

  it('checks removal as well as role changes', () => {
    const source = ['const service = {', '  removeMember(input) { return tx.workspaces.deleteMember(input) },', '}', ''].join('\n')
    expect(checkRevocation(FILE, source).join('\n')).toContain('removeMember')
  })

  it('ignores prose', () => {
    const source = '/** setRole must call invalidate(). */\nexport const NOTE = 1\n'
    expect(checkRevocation(FILE, source)).toEqual([])
  })
})
