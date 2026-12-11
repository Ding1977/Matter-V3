import { describe, expect, it } from 'vitest'
import { renderCatalog } from './lib/catalog-specs.ts'
import { SPEC } from './verify-cordis-catalog.ts'

describe('verify-cordis-catalog', () => {
  it('renders service rows', () => {
    const text = renderCatalog(SPEC, [{ name: 'llmCatalog', owner: 'llm-catalog' }])
    expect(text).toContain('| `llmCatalog` | `llm-catalog` |')
  })
})
