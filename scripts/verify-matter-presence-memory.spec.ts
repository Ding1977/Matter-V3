import { describe, expect, it } from 'vitest'
import { checkPresenceMemory } from './verify-matter-presence-memory.ts'

const FILE = 'packages/interaction/presence/src/index.ts'

describe('verify-matter-presence-memory', () => {
  it('accepts a memory-only module', () => {
    const source = 'export const TTL = 60_000\nexport function create(): Map<string, number> { return new Map() }\n'
    expect(checkPresenceMemory(FILE, source)).toEqual([])
  })

  it('rejects importing the storage port', () => {
    const source = "import type { MatterDb } from '@matter/storage'\nexport const x = 1\n"
    expect(checkPresenceMemory(FILE, source).join('\n')).toContain('memory-only')
  })

  it('rejects importing sqlite', () => {
    const source = "import { DatabaseSync } from 'node:sqlite'\nexport const x = 1\n"
    expect(checkPresenceMemory(FILE, source).join('\n')).toContain('node:sqlite')
  })

  it('rejects an activity reference', () => {
    const source = 'export function touch(activity: unknown): void {}\n'
    expect(checkPresenceMemory(FILE, source).join('\n')).toContain('must not be persisted')
  })

  it('ignores prose', () => {
    const source = '/** Never write activity; presence is a hint. */\nexport const NOTE = 1\n'
    expect(checkPresenceMemory(FILE, source)).toEqual([])
  })
})
