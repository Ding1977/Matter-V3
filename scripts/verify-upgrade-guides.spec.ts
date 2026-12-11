import { describe, expect, it } from 'vitest'
import { checkGuide } from './verify-upgrade-guides.ts'

describe('verify-upgrade-guides', () => {
  it('accepts a well-formed guide', () => {
    const text = '# Change\n\n## Change\n\nOld to new.\n\n## Migration\n\n1. Do it.\n'
    expect(checkGuide('v0.1.0/x/guide.md', text)).toEqual([])
  })

  it('rejects missing sections', () => {
    expect(checkGuide('v0.1.0/x/guide.md', '# T\n')[0]).toContain('missing "## Change"')
  })

  it('rejects an over-budget guide', () => {
    const text = `# T\n\n## Change\n\n${'word '.repeat(600)}\n\n## Migration\n\n1. x\n`
    expect(checkGuide('v0.1.0/x/guide.md', text).some(error => error.includes('units > 500'))).toBe(true)
  })
})
