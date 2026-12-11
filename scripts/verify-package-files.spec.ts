import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkPackageFiles } from './verify-package-files.ts'

const pkg: PackageInfo = { dir: '/p/app', rel: 'app', manifest: { name: '@demo/app', private: false, files: ['lib'] } }

describe('verify-package-files', () => {
  it('accepts an existing files entry', () => {
    expect(checkPackageFiles(pkg, () => true)).toEqual([])
  })

  it('skips private packages', () => {
    expect(checkPackageFiles({ ...pkg, manifest: { ...pkg.manifest, private: true } }, () => false)).toEqual([])
  })

  it('rejects an empty files list', () => {
    expect(checkPackageFiles({ ...pkg, manifest: { ...pkg.manifest, files: [] } }, () => true)[0]).toContain('non-empty files list')
  })

  it('rejects an escaping entry', () => {
    expect(checkPackageFiles({ ...pkg, manifest: { ...pkg.manifest, files: ['../src'] } }, () => true)[0]).toContain('must stay inside')
  })

  it('rejects a missing entry', () => {
    expect(checkPackageFiles(pkg, () => false)[0]).toContain('does not exist')
  })
})
