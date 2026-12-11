import { describe, expect, it } from 'vitest'
import { checkSummary } from './verify-package-readme-summaries.ts'

describe('verify-package-readme-summaries', () => {
  it('accepts a short Summary', () => {
    expect(checkSummary('a/README.md', '# A\n\n## Summary\n\nShort.\n')).toEqual([])
  })

  it('rejects a missing Summary', () => {
    expect(checkSummary('a/README.md', '# A\n')[0]).toContain('missing "## Summary"')
  })

  it('rejects an over-budget Summary', () => {
    expect(checkSummary('a/README.md', `# A\n\n## Summary\n\n${'word '.repeat(120)}\n`)[0]).toContain('> 100')
  })
})
