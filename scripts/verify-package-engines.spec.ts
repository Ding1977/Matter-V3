import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkEngines } from './verify-package-engines.ts'

const pkg: PackageInfo = { dir: '/p/a', rel: 'a', manifest: { name: '@demo/a', private: false, engines: { node: '>=24' } } }

describe('verify-package-engines', () => {
  it('accepts a node range', () => {
    expect(checkEngines(pkg)).toEqual([])
  })

  it('skips private packages', () => {
    expect(checkEngines({ ...pkg, manifest: { ...pkg.manifest, private: true } })).toEqual([])
  })

  it('rejects a missing engines.node', () => {
    expect(checkEngines({ ...pkg, manifest: { ...pkg.manifest, engines: undefined } })[0]).toContain('needs engines.node')
  })

  it('rejects a non-range value', () => {
    expect(checkEngines({ ...pkg, manifest: { ...pkg.manifest, engines: { node: 'latest' } } })[0]).toContain('not a version range')
  })
})
