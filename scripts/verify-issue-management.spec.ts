import { describe, expect, it } from 'vitest'
import { checkIssue } from './verify-issue-management.ts'

const config = { priorities: ['P0', 'P1'], labels: ['bug', 'docs'] }
const valid = '---\npriority: P1\nlabels:\n  - bug\n---\n\n# Title\n'

describe('verify-issue-management', () => {
  it('accepts a valid issue', () => {
    expect(checkIssue('a.md', valid, config)).toEqual([])
  })

  it('rejects an unknown priority', () => {
    expect(checkIssue('a.md', valid.replace('P1', 'P9'), config)[0]).toContain('priority must be one of')
  })

  it('rejects an unknown label', () => {
    expect(checkIssue('a.md', valid.replace('bug', 'nope'), config)[0]).toContain('unknown label')
  })

  it('requires a title', () => {
    expect(checkIssue('a.md', valid.replace('# Title', 'Body'), config)[0]).toContain('level-1 title')
  })
})
