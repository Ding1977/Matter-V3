import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkDependencies } from './verify-package-dependencies.ts'

const core: PackageInfo = { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core' } }
const app: PackageInfo = {
  dir: '/p/app',
  rel: 'app',
  manifest: { name: '@demo/app', dependencies: { '@demo/core': 'workspace:*' } },
}

describe('verify-package-dependencies', () => {
  it('accepts a declared workspace import', () => {
    expect(checkDependencies(app, [core, app], ['@demo/core'])).toEqual([])
  })

  it('accepts a workspace import declared as a dev dependency', () => {
    const bundled: PackageInfo = {
      ...app,
      manifest: { name: '@demo/app', devDependencies: { '@demo/core': 'link:../core' } },
    }
    expect(checkDependencies(bundled, [core, bundled], ['@demo/core'])).toEqual([])
  })

  it('rejects an undeclared workspace import', () => {
    const bare: PackageInfo = { ...app, manifest: { name: '@demo/app' } }
    expect(checkDependencies(bare, [core, bare], ['@demo/core'])[0]).toContain('without declaring')
  })

  it('rejects an unused workspace dependency', () => {
    expect(checkDependencies(app, [core, app], [])[0]).toContain('never imports')
  })

  it('rejects an undeclared external import', () => {
    expect(checkDependencies(core, [core], ['zod'])[0]).toContain('without declaring')
  })

  it('accepts a declared external subpath import', () => {
    const withDev: PackageInfo = { ...core, manifest: { ...core.manifest, devDependencies: { zod: '4.0.0' } } }
    expect(checkDependencies(withDev, [core, withDev], ['zod/mini'])).toEqual([])
  })

  it('rejects an undeclared scoped subpath import', () => {
    expect(checkDependencies(core, [core], ['@demo/tools/client'])[0]).toContain('without declaring')
  })
})
