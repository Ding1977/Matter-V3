import { describe, expect, it } from 'vitest'
import { checkPath } from './verify-agent-note-classification.ts'

describe('verify-agent-note-classification', () => {
  it('accepts a valid path', () => {
    expect(checkPath('.agents/notes/proposed/process/2026-01-01-topic.md')).toEqual([])
    expect(checkPath('.agents/notes/archived/testing/2026-01-01-topic.md')).toEqual([])
  })

  it('rejects an unknown class', () => {
    expect(checkPath('.agents/notes/proposed/misc/2026-01-01-topic.md')[0]).toContain('unknown class misc')
  })

  it('rejects a malformed filename', () => {
    expect(checkPath('.agents/notes/proposed/process/topic.md')[0]).toContain('yyyy-mm-dd')
  })

  it('rejects a path outside the notes tree', () => {
    expect(checkPath('docs/topic.md')[0]).toContain('outside .agents/notes')
  })
})
