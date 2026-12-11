import { describe, expect, it } from 'vitest'
import { checkTools } from './verify-tool-catalog.ts'

const valid = [{
  name: 'read',
  description: 'Read a file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}]

describe('verify-tool-catalog', () => {
  it('accepts a valid tool', () => {
    expect(checkTools(valid)).toEqual([])
  })

  it('rejects a missing description', () => {
    expect(checkTools([{ ...valid[0], description: '' }])[0]).toContain('description must be non-empty')
  })

  it('rejects a non-object parameter schema', () => {
    expect(checkTools([{ ...valid[0], parameters: 'x' }])[0]).toContain('parameters must be an object schema')
  })

  it('rejects a required field not declared in properties', () => {
    expect(checkTools([{ ...valid[0], parameters: { type: 'object', properties: { path: {} }, required: ['missing'] } }])[0]).toContain('not a declared property')
  })

  it('rejects duplicate tools', () => {
    expect(checkTools([valid[0], valid[0]])[0]).toContain('duplicate tool')
  })
})
