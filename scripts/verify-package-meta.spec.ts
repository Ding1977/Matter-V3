import { describe, expect, it } from 'vitest'
import { checkManifest } from './verify-package-meta.ts'

const valid = { name: '@demo/core', version: '0.1.0', license: 'MIT', type: 'module', private: true }

describe('verify-package-meta', () => {
  it('accepts a valid manifest', () => {
    expect(checkManifest(valid)).toEqual([])
  })

  it('rejects a non-semver version', () => {
    expect(checkManifest({ ...valid, version: 'latest' })).toContain('version must be semver')
  })

  it('rejects a non-module package', () => {
    expect(checkManifest({ ...valid, type: 'commonjs' })).toContain('type must be "module"')
  })

  it('requires exports or files for a publishable package', () => {
    expect(checkManifest({ ...valid, private: false })).toContain('publishable package needs exports or private: true')
  })
})
