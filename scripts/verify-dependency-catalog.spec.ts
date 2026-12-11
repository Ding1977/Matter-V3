import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { compareCatalog, renderDependencyCatalog } from './lib/catalogs.ts'

const packages: PackageInfo[] = [
  { dir: '/p/app', rel: 'app', manifest: { name: '@demo/app', dependencies: { '@demo/core': 'workspace:*' } } },
  { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core' } },
]

describe('dependency catalog', () => {
  it('renders packages and dependencies', () => {
    const text = renderDependencyCatalog(packages)
    expect(text).toContain('| `@demo/app` | `@demo/core` (`workspace:*`) |')
    expect(text).toContain('| `@demo/core` | - |')
  })

  it('detects a stale catalog', () => {
    expect(compareCatalog('docs/x.md', 'a', 'b')[0]).toContain('stale')
  })

  it('detects a missing catalog', () => {
    expect(compareCatalog('docs/x.md', 'a', null)[0]).toContain('missing')
  })
})
