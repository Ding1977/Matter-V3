import { describe, expect, it } from 'vitest'
import { compareSnapshot, parseSnapshotMode } from './verify-snapshot.ts'

describe('verify-snapshot', () => {
  it('defaults to replay and accepts record/refresh', () => {
    expect(parseSnapshotMode(undefined)).toBe('replay')
    expect(parseSnapshotMode('replay')).toBe('replay')
    expect(parseSnapshotMode('record')).toBe('record')
    expect(parseSnapshotMode('refresh')).toBe('record')
    expect(parseSnapshotMode('nope')).toBeNull()
  })

  it('accepts equal snapshots ignoring trailing whitespace', () => {
    expect(compareSnapshot('a\n', 'a\r\n')).toEqual([])
  })

  it('rejects different snapshots', () => {
    expect(compareSnapshot('a', 'b')[0]).toContain('differs')
  })
})
