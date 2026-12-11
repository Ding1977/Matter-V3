import { describe, expect, it } from 'vitest'
import { checkOptionalImports } from './verify-optional-dependency-imports.ts'

const manifest = { name: '@demo/app', optionalDependencies: { 'left-pad': '^1.3.0' } }

describe('verify-optional-dependency-imports', () => {
  it('accepts a dynamic import of an optional dependency', () => {
    expect(checkOptionalImports(manifest, [])).toEqual([])
  })

  it('rejects a static import of an optional dependency', () => {
    expect(checkOptionalImports(manifest, ['left-pad'])[0]).toContain('imported statically')
  })

  it('ignores non-optional imports', () => {
    expect(checkOptionalImports(manifest, ['@demo/core'])).toEqual([])
  })
})
