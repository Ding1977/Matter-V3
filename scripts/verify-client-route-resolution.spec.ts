import { describe, expect, it } from 'vitest'
import { checkRoutes } from './verify-client-route-resolution.ts'

describe('verify-client-route-resolution', () => {
  it('accepts valid resolved routes', () => {
    expect(checkRoutes([{ id: 'home', path: '/', component: './home.ts' }], () => true)).toEqual([])
  })

  it('rejects a path without a leading slash', () => {
    expect(checkRoutes([{ id: 'home', path: 'home', component: './home.ts' }], () => true)[0]).toContain('must start with')
  })

  it('rejects a missing component', () => {
    expect(checkRoutes([{ id: 'home', path: '/', component: './missing.ts' }], () => false)[0]).toContain('does not exist')
  })

  it('rejects duplicate ids and paths', () => {
    const routes = [
      { id: 'home', path: '/', component: './home.ts' },
      { id: 'home', path: '/', component: './home.ts' },
    ]
    const errors = checkRoutes(routes, () => true)
    expect(errors.some(error => error.includes('duplicate id'))).toBe(true)
    expect(errors.some(error => error.includes('duplicate path'))).toBe(true)
  })
})
