import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkPackageExports } from './verify-package-exports.ts'

const pkg: PackageInfo = {
  dir: '/p/app',
  rel: 'app',
  manifest: {
    name: '@demo/app',
    private: false,
    main: './lib/index.js',
    exports: { '.': { types: './lib/index.d.ts', import: './lib/index.js' } },
  },
}

describe('verify-package-exports', () => {
  it('accepts consistent exports', () => {
    expect(checkPackageExports(pkg, () => true)).toEqual([])
  })

  it('rejects a main that is not the root export', () => {
    expect(checkPackageExports({ ...pkg, manifest: { ...pkg.manifest, main: './other.js' } }, () => true)[0]).toContain('not the root export')
  })

  it('rejects a missing export target', () => {
    expect(checkPackageExports(pkg, () => false)[0]).toContain('does not exist')
  })

  it('rejects a publishable package without exports', () => {
    expect(checkPackageExports({ ...pkg, manifest: { name: '@demo/app', private: false } }, () => true)[0]).toContain('needs exports')
  })

  it('allows a private package without exports', () => {
    expect(checkPackageExports({ ...pkg, manifest: { name: '@demo/app', private: true } }, () => true)).toEqual([])
  })

  it('accepts a glob export whose directory exists', () => {
    const withGlob: PackageInfo = {
      ...pkg,
      manifest: {
        ...pkg.manifest,
        exports: { '.': { types: './lib/index.d.ts', import: './lib/index.js' }, './locale/*.json': './locale/*.json' },
      },
    }
    expect(checkPackageExports(withGlob, path => path.startsWith('/p/app/locale') || path.startsWith('/p/app/lib'))).toEqual([])
  })
})
