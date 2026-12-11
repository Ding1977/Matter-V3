import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkConstraints } from './verify-constraints.ts'

function pkg(name: string, dependencies: Record<string, string> = {}): PackageInfo {
  return { dir: `/p/${name}`, rel: name, manifest: { name, dependencies } }
}

describe('constraints', () => {
  it('accepts an acyclic workspace', () => {
    expect(checkConstraints([pkg('@demo/core'), pkg('@demo/app', { '@demo/core': 'workspace:*' })])).toEqual([])
  })

  it('rejects a dependency cycle', () => {
    const errors = checkConstraints([
      pkg('@demo/a', { '@demo/b': 'workspace:*' }),
      pkg('@demo/b', { '@demo/a': 'workspace:*' }),
    ])
    expect(errors[0]).toContain('dependency cycle')
  })

  it('rejects duplicate package names', () => {
    expect(checkConstraints([pkg('@demo/a'), pkg('@demo/a')])[0]).toContain('duplicate package name')
  })

  it('rejects a self dependency', () => {
    expect(checkConstraints([pkg('@demo/a', { '@demo/a': 'workspace:*' })])[0]).toContain('depends on itself')
  })
})
