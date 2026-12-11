import { describe, expect, it } from 'vitest'
import { checkConfigValues, renderConfigValues } from './verify-config-values.ts'

const valid = { keys: [{ key: 'ui.theme', type: 'enum', values: ['light', 'dark'] }] }

describe('verify-config-values', () => {
  it('accepts enum values', () => {
    expect(checkConfigValues(valid)).toEqual([])
  })

  it('rejects an empty values array', () => {
    expect(checkConfigValues({ keys: [{ key: 'ui.theme', type: 'enum', values: [] }] })[0]).toContain('non-empty array')
  })

  it('rejects duplicate values', () => {
    expect(checkConfigValues({ keys: [{ key: 'ui.theme', type: 'enum', values: ['a', 'a'] }] })[0]).toContain('duplicate value')
  })

  it('rejects values on a non-enum key', () => {
    expect(checkConfigValues({ keys: [{ key: 'ui.theme', type: 'string', values: ['a'] }] })[0]).toContain('only apply to enum')
  })

  it('renders value rows', () => {
    expect(renderConfigValues(valid)).toContain('| `ui.theme` | light, dark |')
  })
})
