import { describe, expect, it } from 'vitest'
import { checkPluginExports } from './verify-plugin-entry-exports.ts'

describe('verify-plugin-entry-exports', () => {
  it('accepts an apply plugin', () => {
    expect(checkPluginExports('p/src/index.ts', "export function apply(ctx: unknown) { void ctx }\nexport const name = 'demo'\n")).toEqual([])
  })

  it('accepts a default service export', () => {
    expect(checkPluginExports('p/src/index.ts', 'export default { name: "demo" }\n')).toEqual([])
  })

  it('rejects apply plus default export', () => {
    const text = 'export function apply() {}\nexport default {}\n'
    expect(checkPluginExports('p/src/index.ts', text)[0]).toContain('must not also default-export')
  })

  it('rejects an entry with neither form', () => {
    expect(checkPluginExports('p/src/index.ts', 'export const x = 1\n')[0]).toContain('must export "apply"')
  })

  it('rejects a non-string name export', () => {
    expect(checkPluginExports('p/src/index.ts', 'export function apply() {}\nexport const name = 1\n')[0]).toContain('string literal')
  })
})
