import { describe, expect, it } from 'vitest'
import { checkConfigKeys, SPEC } from './verify-config-catalog.ts'

describe('verify-config-catalog', () => {
  it('accepts valid keys', () => {
    expect(checkConfigKeys([{ key: 'ui.theme', type: 'enum', default: 'system' }])).toEqual([])
  })

  it('rejects an invalid key', () => {
    expect(checkConfigKeys([{ key: 'UI theme', type: 'string', default: 'x' }])[0]).toContain('dotted camelCase')
  })

  it('rejects an invalid type', () => {
    expect(checkConfigKeys([{ key: 'ui.theme', type: 'other', default: 'x' }])[0]).toContain('type must be one of')
  })

  it('rejects an empty default', () => {
    expect(checkConfigKeys([{ key: 'ui.theme', type: 'string', default: ' ' }])[0]).toContain('default must be non-empty')
  })

  it('renders config rows', () => {
    expect(SPEC.columns[0].value({ key: 'ui.theme' })).toBe('`ui.theme`')
  })
})
