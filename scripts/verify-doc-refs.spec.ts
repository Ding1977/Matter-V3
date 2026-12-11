import { describe, expect, it } from 'vitest'
import { findDocRefs } from './verify-doc-refs.ts'

describe('verify-doc-refs', () => {
  it('finds docs and Agent Note references', () => {
    expect(findDocRefs('See docs/AGENTS.md and .agents/notes/README.md.')).toEqual([
      '.agents/notes/README.md',
      'docs/AGENTS.md',
    ])
  })

  it('ignores URLs and non-Markdown paths', () => {
    expect(findDocRefs('https://example.com/docs/x.md docs/scripts/verify.ts')).toEqual([])
  })
})
