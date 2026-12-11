import { describe, expect, it } from 'vitest'
import { checkRelease } from './verify-release.ts'

const names = new Set(['@demo/app', '@demo/core', '@demo/experimental'])
const valid = {
  version: '0.1.0',
  packages: ['@demo/app', '@demo/core'],
  checks: ['tag-matches-version', 'packages-published'],
}

describe('verify-release', () => {
  it('accepts a valid release', () => {
    expect(checkRelease(valid, names)).toEqual([])
  })

  it('rejects a non-semver version', () => {
    expect(checkRelease({ ...valid, version: 'latest' }, names)[0]).toContain('semver')
  })

  it('rejects a package outside the workspace', () => {
    expect(checkRelease({ ...valid, packages: ['@demo/missing'] }, names)[0]).toContain('not in the workspace')
  })

  it('requires mandatory checks', () => {
    expect(checkRelease({ ...valid, checks: [] }, names)).toContain('missing required check tag-matches-version')
  })
})
