import { describe, expect, it } from 'vitest'
import { checkArchivedNote } from './verify-archived-agent-notes.ts'

const valid = '# Agent Note: Topic\n\nStatus: implemented\nArchived: 2026-01-01\n\n## Problem\n'

describe('verify-archived-agent-notes', () => {
  it('accepts a frozen note', () => {
    expect(checkArchivedNote('a.md', valid)).toEqual([])
  })

  it('requires implemented status', () => {
    expect(checkArchivedNote('a.md', valid.replace('Status: implemented', 'Status: proposed'))[0]).toContain('Status: implemented')
  })

  it('requires the Archived line', () => {
    expect(checkArchivedNote('a.md', valid.replace('Archived: 2026-01-01', ''))[0]).toContain('Archived: YYYY-MM-DD')
  })
})
