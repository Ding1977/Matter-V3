import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkClientPackage } from './verify-client-packages.ts'

const pkg: PackageInfo = {
  dir: '/p/client',
  rel: 'client',
  manifest: {
    name: '@demo/client',
    type: 'module',
    dsh: { client: { entry: './src/client/apply/index.ts' } },
  },
}

describe('verify-client-packages', () => {
  it('accepts a declared client entry', () => {
    expect(checkClientPackage(pkg, () => true)).toEqual([])
  })

  it('rejects a missing client entry', () => {
    expect(checkClientPackage({ ...pkg, manifest: { ...pkg.manifest, dsh: undefined } }, () => true)[0]).toContain('dsh.client.entry')
  })

  it('rejects a non-module package', () => {
    expect(checkClientPackage({ ...pkg, manifest: { ...pkg.manifest, type: 'commonjs' } }, () => true)[0]).toContain('type "module"')
  })

  it('rejects an entry outside src/client', () => {
    expect(checkClientPackage({ ...pkg, manifest: { ...pkg.manifest, dsh: { client: { entry: './src/server.ts' } } } }, () => true)[0]).toContain('into src/client')
  })

  it('rejects a missing entry file', () => {
    expect(checkClientPackage(pkg, () => false)[0]).toContain('does not exist')
  })
})
