import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { nodeId, renderModuleGraph } from './lib/catalogs.ts'

const packages: PackageInfo[] = [
  { dir: '/p/app', rel: 'app', manifest: { name: '@demo/app', dependencies: { '@demo/core': 'workspace:*' } } },
  { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core' } },
]

describe('module graph', () => {
  it('renders nodes and workspace edges', () => {
    const text = renderModuleGraph(packages)
    expect(text).toContain('graph LR')
    expect(text).toContain('_demo_app["@demo/app"]')
    expect(text).toContain('_demo_app --> _demo_core')
  })

  it('sanitizes node ids', () => {
    expect(nodeId('@demo/app')).toBe('_demo_app')
  })
})
