import { describe, expect, it } from 'vitest'
import { checkNote } from './verify-agent-note-format.ts'

const FILE = '.agents/notes/proposed/process/2026-01-01-topic.md'

const valid = `# Agent Note: Topic

Status: proposed

## Problem

Why.

## Decision

What.

## Alternatives considered

Other.

## Consequences

Result.
`

describe('verify-agent-note-format', () => {
  it('accepts a well-formed proposed note', () => {
    expect(checkNote(FILE, valid)).toEqual([])
  })

  it('rejects a status that disagrees with the lifecycle', () => {
    const text = valid.replace('Status: proposed', 'Status: implemented')
    expect(checkNote(FILE, text).join('\n')).toContain('does not match lifecycle proposed')
  })

  it('rejects a missing required heading', () => {
    const text = valid.replace('## Consequences\n\nResult.\n', '')
    expect(checkNote(FILE, text).join('\n')).toContain('missing required heading ## Consequences')
  })

  it('requires an Archived line for archived notes', () => {
    const archivedText = valid
      .replace('Status: proposed', 'Status: implemented')
    const archivedPath = '.agents/notes/archived/process/2026-01-01-topic.md'
    expect(checkNote(archivedPath, archivedText).join('\n')).toContain('Archived: YYYY-MM-DD')
  })
})
