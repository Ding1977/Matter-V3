import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkPublishConfig } from './verify-package-publish-config.ts'

const pkg: PackageInfo = { dir: '/p/a', rel: 'a', manifest: { name: '@demo/a', private: false, publishConfig: { access: 'public' } } }

describe('verify-package-publish-config', () => {
  it('accepts public access', () => {
    expect(checkPublishConfig(pkg)).toEqual([])
  })

  it('skips private packages', () => {
    expect(checkPublishConfig({ ...pkg, manifest: { ...pkg.manifest, private: true } })).toEqual([])
  })

  it('rejects a missing publishConfig', () => {
    expect(checkPublishConfig({ ...pkg, manifest: { ...pkg.manifest, publishConfig: undefined } })[0]).toContain('needs publishConfig')
  })

  it('rejects restricted access', () => {
    expect(checkPublishConfig({ ...pkg, manifest: { ...pkg.manifest, publishConfig: { access: 'restricted' } } })[0]).toContain('public access')
  })
})
