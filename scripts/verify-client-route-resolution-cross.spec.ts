import { describe, expect, it } from 'vitest'
import { checkCrossFileRoutes } from './verify-client-route-resolution.ts'

describe('verify-client-route-resolution cross-file', () => {
  it('accepts disjoint routes', () => {
    expect(checkCrossFileRoutes([
      { file: 'a.json', route: { id: 'home', path: '/' } },
      { file: 'b.ts', route: { id: 'detail', path: '/detail' } },
    ])).toEqual([])
  })

  it('rejects a duplicate id across files', () => {
    const errors = checkCrossFileRoutes([
      { file: 'a.json', route: { id: 'home', path: '/' } },
      { file: 'b.ts', route: { id: 'home', path: '/other' } },
    ])
    expect(errors[0]).toContain('duplicated across')
  })

  it('rejects a duplicate path across files', () => {
    const errors = checkCrossFileRoutes([
      { file: 'a.json', route: { id: 'home', path: '/' } },
      { file: 'b.ts', route: { id: 'landing', path: '/' } },
    ])
    expect(errors[0]).toContain('duplicated across')
  })
})
