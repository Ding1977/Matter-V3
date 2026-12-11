import { describe, expect, it } from 'vitest'
import { checkFormat } from './verify-persistence-formats.ts'

const valid = { version: '0.1.0', fields: [{ name: 'id', type: 'string' }] }

describe('verify-persistence-formats', () => {
  it('accepts a valid format schema', () => {
    expect(checkFormat('v0.1.0.schema.json', '0.1.0', valid)).toEqual([])
  })

  it('rejects a version mismatch', () => {
    expect(checkFormat('v0.2.0.schema.json', '0.2.0', valid)[0]).toContain('!= schema version')
  })

  it('rejects empty fields', () => {
    expect(checkFormat('v0.1.0.schema.json', '0.1.0', { version: '0.1.0', fields: [] })[0]).toContain('non-empty array')
  })

  it('rejects duplicate fields and empty types', () => {
    const schema = { version: '0.1.0', fields: [{ name: 'id', type: 'string' }, { name: 'id', type: '' }] }
    const errors = checkFormat('v0.1.0.schema.json', '0.1.0', schema)
    expect(errors.some(error => error.includes('duplicate field id'))).toBe(true)
    expect(errors.some(error => error.includes('type must be non-empty'))).toBe(true)
  })
})
