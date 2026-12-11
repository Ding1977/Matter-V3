import { describe, expect, it } from 'vitest'
import { checkPersistence, hashText } from './verify-persistence-changes.ts'

describe('verify-persistence-changes', () => {
  it('accepts registered, unchanged records', () => {
    const files = new Map([['a.md', '# A\n']])
    expect(checkPersistence(files, [{ path: 'a.md', sha256: hashText('# A\n') }])).toEqual([])
  })

  it('rejects an edited record', () => {
    const files = new Map([['a.md', '# A changed\n']])
    expect(checkPersistence(files, [{ path: 'a.md', sha256: hashText('# A\n') }])[0]).toContain('append-only')
  })

  it('rejects an unregistered record', () => {
    expect(checkPersistence(new Map([['b.md', 'x']]), [])[0]).toContain('unregistered')
  })

  it('rejects a missing registered record', () => {
    expect(checkPersistence(new Map(), [{ path: 'a.md', sha256: 'x' }])[0]).toContain('missing')
  })
})
