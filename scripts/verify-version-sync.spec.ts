import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkVersionSync } from './verify-version-sync.ts'

function pkg(name: string, version?: string): PackageInfo {
  return { dir: `/p/${name}`, rel: name, manifest: { name, version } }
}

describe('verify-version-sync', () => {
  it('accepts identical semver versions', () => {
    expect(checkVersionSync([pkg('a', '0.1.0'), pkg('b', '0.1.0')])).toEqual([])
  })

  it('rejects mismatched versions', () => {
    expect(checkVersionSync([pkg('a', '0.1.0'), pkg('b', '0.2.0')])[0]).toContain('!=')
  })

  it('rejects a non-semver version', () => {
    expect(checkVersionSync([pkg('a', 'latest')])[0]).toContain('must be semver')
  })

  it('rejects an empty workspace', () => {
    expect(checkVersionSync([])).toEqual(['workspace has no packages'])
  })
})
