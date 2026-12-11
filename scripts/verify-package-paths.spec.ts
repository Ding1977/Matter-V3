import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkPackagePath } from './verify-package-paths.ts'

const pkg: PackageInfo = {
  dir: '/p/core',
  rel: 'core',
  manifest: { name: '@demo/core', exports: { '.': './src/index.ts' } },
}

describe('verify-package-paths', () => {
  it('accepts a matching directory and source export', () => {
    expect(checkPackagePath(pkg, () => true)).toEqual([])
  })

  it('rejects a directory that does not match the name', () => {
    expect(checkPackagePath({ ...pkg, rel: 'other' }, () => true)[0]).toContain('does not match')
  })

  it('rejects an export escaping the package', () => {
    expect(checkPackagePath({ ...pkg, manifest: { ...pkg.manifest, exports: { '.': '../x.ts' } } }, () => true)[0]).toContain('inside the package')
  })

  it('rejects a missing source export target', () => {
    expect(checkPackagePath(pkg, () => false)[0]).toContain('does not exist')
  })

  it('allows the dsh- prefix in package names', () => {
    expect(checkPackagePath({ ...pkg, rel: 'agent', manifest: { name: '@deepseek-ai/dsh-agent', exports: {} } }, () => true)).toEqual([])
  })
})
