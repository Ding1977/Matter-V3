import { describe, expect, it } from 'vitest'
import { checkClientCatalog, renderClientCatalog } from './verify-client-catalog.ts'

const valid = { components: [{ name: 'Button', module: '@demo/client-demo', props: ['label'] }] }

describe('verify-client-catalog', () => {
  it('accepts a valid catalog', () => {
    expect(checkClientCatalog(valid)).toEqual([])
  })

  it('rejects a non-PascalCase component', () => {
    expect(checkClientCatalog({ components: [{ ...valid.components[0], name: 'button' }] })[0]).toContain('PascalCase')
  })

  it('rejects duplicate props', () => {
    expect(checkClientCatalog({ components: [{ ...valid.components[0], props: ['label', 'label'] }] })[0]).toContain('duplicate prop')
  })

  it('renders component rows', () => {
    expect(renderClientCatalog(valid)).toContain('| `Button` | `@demo/client-demo` | `label` |')
  })
})
