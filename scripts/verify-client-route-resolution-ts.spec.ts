import { describe, expect, it } from 'vitest'
import { extractTsRoutes } from './verify-client-route-resolution.ts'

describe('verify-client-route-resolution TS tables', () => {
  it('extracts exported route literals', () => {
    const text = "export const routes = [{ id: 'home', path: '/', component: './home.ts' }]\n"
    expect(extractTsRoutes('routes.ts', text)).toEqual({
      routes: [{ id: 'home', path: '/', component: './home.ts' }],
      errors: [],
    })
  })

  it('rejects non-literal route fields', () => {
    const text = 'const component = "./home.ts"\nexport const routes = [{ id: "home", path: "/", component }]\n'
    expect(extractTsRoutes('routes.ts', text).errors[0]).toContain('must be a string literal')
  })

  it('rejects a non-array route table', () => {
    expect(extractTsRoutes('routes.ts', 'export const routes = makeRoutes()\n').errors[0]).toContain('array literal')
  })

  it('rejects a missing route table', () => {
    expect(extractTsRoutes('routes.ts', 'export const other = []\n').errors[0]).toContain('missing exported routes')
  })
})
