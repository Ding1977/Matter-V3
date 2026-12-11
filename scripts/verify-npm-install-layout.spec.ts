import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkLayout } from './verify-npm-install-layout.ts'

const pkg: PackageInfo = {
  dir: '/p/app',
  rel: 'app',
  manifest: {
    name: '@demo/app',
    private: false,
    files: ['lib'],
    exports: { '.': { types: './lib/index.d.ts', import: './lib/index.js' } },
  },
}

describe('verify-npm-install-layout', () => {
  it('accepts a publishable layout', () => {
    expect(checkLayout(pkg, () => true)).toEqual([])
  })

  it('skips private packages', () => {
    expect(checkLayout({ ...pkg, manifest: { ...pkg.manifest, private: true } }, () => false)).toEqual([])
  })

  it('requires a files list', () => {
    expect(checkLayout({ ...pkg, manifest: { ...pkg.manifest, files: [] } }, () => true)[0]).toContain('files list')
  })

  it('rejects an export outside the published files', () => {
    const manifest = { ...pkg.manifest, exports: { '.': './src/index.ts' } }
    expect(checkLayout({ ...pkg, manifest }, () => true)[0]).toContain('outside files')
  })

  it('rejects a missing export target', () => {
    expect(checkLayout(pkg, () => false)[0]).toContain('does not exist')
  })
})
