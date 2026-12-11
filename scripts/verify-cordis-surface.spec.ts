import { describe, expect, it } from 'vitest'
import { checkCordisSurface, renderCordisSurface } from './verify-cordis-surface.ts'

const valid = {
  package: '@demo/client-demo',
  surfaces: [{ name: 'ctx.ui', kind: 'service', description: 'Access UI services' }],
}

describe('verify-cordis-surface', () => {
  it('accepts a valid surface catalog', () => {
    expect(checkCordisSurface(valid)).toEqual([])
  })

  it('rejects an unscoped package', () => {
    expect(checkCordisSurface({ ...valid, package: 'demo' })[0]).toContain('must be scoped')
  })

  it('rejects a surface outside ctx', () => {
    expect(checkCordisSurface({ ...valid, surfaces: [{ name: 'ui', kind: 'service', description: 'x' }] })[0]).toContain('start with ctx.')
  })

  it('rejects an invalid kind', () => {
    expect(checkCordisSurface({ ...valid, surfaces: [{ name: 'ctx.ui', kind: 'other', description: 'x' }] })[0]).toContain('kind must be one of')
  })

  it('renders surface rows', () => {
    expect(renderCordisSurface(valid)).toContain('| `ctx.ui` | service | Access UI services |')
  })
})
