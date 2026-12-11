import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkNodeNextTypes } from './verify-node-next-types.ts'

const pkg: PackageInfo = {
  dir: '/p/core',
  rel: 'core',
  manifest: {
    name: '@demo/core',
    private: false,
    exports: { '.': { types: './lib/index.d.ts', import: './lib/index.js' } },
  },
}

describe('verify-node-next-types', () => {
  it('accepts existing exported declarations', () => {
    expect(checkNodeNextTypes(pkg, () => true, () => 'export declare const core = 1')).toEqual([])
  })

  it('rejects a publishable package without types', () => {
    const manifest = { ...pkg.manifest, exports: { '.': './lib/index.js' } }
    expect(checkNodeNextTypes({ ...pkg, manifest }, () => true, () => '').some(error => error.includes('needs a types condition'))).toBe(true)
  })

  it('rejects missing declarations', () => {
    expect(checkNodeNextTypes(pkg, () => false, () => '')[0]).toContain('does not exist')
  })

  it('rejects declarations without exports', () => {
    expect(checkNodeNextTypes(pkg, () => true, () => 'declare const x: number')[0]).toContain('has no exports')
  })
})
