import { describe, expect, it } from 'vitest'
import { checkInspectCatalog, renderInspectCatalog } from './verify-cordis-inspect-catalog.ts'

const valid = { inspections: [{ name: 'services', description: 'List registered services' }] }

describe('verify-cordis-inspect-catalog', () => {
  it('accepts a valid inspection catalog', () => {
    expect(checkInspectCatalog(valid)).toEqual([])
  })

  it('rejects a missing description', () => {
    expect(checkInspectCatalog({ inspections: [{ name: 'services' }] })[0]).toContain('description must be non-empty')
  })

  it('rejects duplicate inspections', () => {
    expect(checkInspectCatalog({ inspections: [valid.inspections[0], valid.inspections[0]] })[0]).toContain('duplicate inspection')
  })

  it('renders inspection rows', () => {
    expect(renderInspectCatalog(valid)).toContain('| `services` | List registered services |')
  })
})
