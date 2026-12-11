import { describe, expect, it } from 'vitest'
import { checkExemptions, specPathFor } from './verify-coverage-exempt-heavy.ts'

const context = {
  lines: (file: string) => (file === 'scripts/lib/heavy.ts' || file === 'scripts/covered.ts' ? 200 : 40),
  hasSpec: (file: string) => file === 'scripts/covered.ts',
  scripts: new Set(['packages:fixtures']),
}

const manifest = {
  heavyLines: 120,
  exemptions: [{
    file: 'scripts/lib/heavy.ts',
    reason: 'Exercised end-to-end by the fixture aggregate and its gates.',
    lane: 'packages:fixtures',
  }],
}

describe('verify-coverage-exempt-heavy', () => {
  it('derives the self-test path', () => {
    expect(specPathFor('scripts/lib/heavy.ts')).toBe('scripts/lib/heavy.spec.ts')
  })

  it('accepts a reasoned exemption for a heavy unspecced file', () => {
    expect(checkExemptions(manifest, ['scripts/lib/heavy.ts'], context)).toEqual([])
  })

  it('rejects a heavy file without a spec or exemption', () => {
    expect(checkExemptions({ heavyLines: 120, exemptions: [] }, ['scripts/lib/heavy.ts'], context)[0])
      .toContain('no self-test and no exemption')
  })

  it('rejects an exemption for a file that already has a spec', () => {
    const errors = checkExemptions(
      { heavyLines: 120, exemptions: [{ ...manifest.exemptions[0], file: 'scripts/covered.ts' }] },
      ['scripts/covered.ts'],
      context,
    )
    expect(errors[0]).toContain('drop the exemption')
  })

  it('rejects an exemption below the heavy threshold', () => {
    const errors = checkExemptions(
      { heavyLines: 120, exemptions: [{ ...manifest.exemptions[0], file: 'scripts/lib/small.ts' }] },
      [],
      context,
    )
    expect(errors[0]).toContain('below the 120-line heavy threshold')
  })

  it('rejects an unknown lane and a short reason', () => {
    const errors = checkExemptions(
      { heavyLines: 120, exemptions: [{ file: 'scripts/lib/heavy.ts', reason: 'short', lane: 'nope' }] },
      ['scripts/lib/heavy.ts'],
      context,
    )
    expect(errors.join('\n')).toContain('not a package.json script')
    expect(errors.join('\n')).toContain('at least 20 characters')
  })

  it('rejects a malformed manifest', () => {
    expect(checkExemptions({}, [], context)[0]).toContain('heavyLines')
    expect(checkExemptions({ heavyLines: 120, exemptions: 'x' }, [], context)[0]).toContain('exemptions must be an array')
  })
})
