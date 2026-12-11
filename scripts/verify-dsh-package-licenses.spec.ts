import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkLicenses } from './verify-dsh-package-licenses.ts'

const pkg: PackageInfo = { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core', license: 'MIT' } }

describe('verify-dsh-package-licenses', () => {
  it('accepts an allowed license with a LICENSE file', () => {
    expect(checkLicenses([pkg], undefined, () => true)).toEqual([])
  })

  it('rejects a missing license', () => {
    expect(checkLicenses([{ ...pkg, manifest: { ...pkg.manifest, license: undefined } }], undefined, () => true)[0]).toContain('missing license')
  })

  it('rejects a disallowed license', () => {
    expect(checkLicenses([{ ...pkg, manifest: { ...pkg.manifest, license: 'GPL-3.0' } }], undefined, () => true)[0]).toContain('not allowed')
  })

  it('rejects a missing LICENSE file', () => {
    expect(checkLicenses([pkg], undefined, () => false)[0]).toContain('missing LICENSE file')
  })
})
