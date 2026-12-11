import { describe, expect, it } from 'vitest'
import { checkLimitations } from './verify-package-readme-limitations.ts'

const valid = '# A\n\n## Summary\n\nShort.\n\n## Known Limitations and Deferred Work\n\n- Fixture only.\n'

describe('verify-package-readme-limitations', () => {
  it('accepts a final section with a bullet', () => {
    expect(checkLimitations('a/README.md', valid)).toEqual([])
  })

  it('rejects a missing bullet', () => {
    expect(checkLimitations('a/README.md', valid.replace('- Fixture only.', 'None.'))[0]).toContain('at least one')
  })

  it('rejects a duplicate heading', () => {
    const text = `${valid}\n## Known Limitations and Deferred Work\n\n- Again.\n`
    expect(checkLimitations('a/README.md', text)[0]).toContain('exactly once')
  })
})
