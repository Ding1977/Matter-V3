import { describe, expect, it } from 'vitest'
import { checkSessionFields } from './verify-session-format-catalog.ts'

describe('verify-session-format-catalog', () => {
  it('accepts a valid field', () => {
    expect(checkSessionFields([{ name: 'id', type: 'string', required: true }])).toEqual([])
  })

  it('rejects a non-camelCase name', () => {
    expect(checkSessionFields([{ name: 'ID', type: 'string', required: true }])[0]).toContain('camelCase')
  })

  it('rejects an invalid type', () => {
    expect(checkSessionFields([{ name: 'id', type: 'uuid', required: true }])[0]).toContain('type must be one of')
  })

  it('rejects a non-boolean required flag', () => {
    expect(checkSessionFields([{ name: 'id', type: 'string', required: 'yes' }])[0]).toContain('required must be a boolean')
  })

  it('rejects duplicate fields', () => {
    expect(checkSessionFields([{ name: 'id', type: 'string', required: true }, { name: 'id', type: 'string', required: true }])[0]).toContain('duplicate field')
  })
})
