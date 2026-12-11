import { describe, expect, it } from 'vitest'
import { checkSessionFormatStatus } from './verify-session-format-status.ts'

const valid = { current: '0.1.0', supported: ['0.1.0'], schema: 'v0.1.0.schema.json' }

describe('verify-session-format-status', () => {
  it('accepts a valid status', () => {
    expect(checkSessionFormatStatus(valid, () => true)).toEqual([])
  })

  it('requires current in supported', () => {
    expect(checkSessionFormatStatus({ ...valid, supported: ['0.2.0'] }, () => true)[0]).toContain('supported must include current')
  })

  it('requires the schema file to exist', () => {
    expect(checkSessionFormatStatus(valid, () => false)[0]).toContain('does not exist')
  })

  it('rejects a schema that does not name the current version', () => {
    expect(checkSessionFormatStatus({ ...valid, schema: 'v0.2.0.schema.json' }, () => true)[0]).toContain('must name the current')
  })
})
