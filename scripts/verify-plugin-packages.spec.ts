import { describe, expect, it } from 'vitest'
import { checkPluginPackages, renderPluginPackages } from './verify-plugin-packages.ts'

const valid = { packages: [{ name: '@demo/plugin', kind: 'plugin', entry: 'src/index.ts' }] }

describe('verify-plugin-packages', () => {
  it('accepts a valid package list', () => {
    expect(checkPluginPackages(valid)).toEqual([])
  })

  it('rejects an unscoped package', () => {
    expect(checkPluginPackages({ packages: [{ ...valid.packages[0], name: 'plugin' }] })[0]).toContain('must be scoped')
  })

  it('rejects an invalid kind', () => {
    expect(checkPluginPackages({ packages: [{ ...valid.packages[0], kind: 'other' }] })[0]).toContain('kind must be one of')
  })

  it('rejects an entry outside src', () => {
    expect(checkPluginPackages({ packages: [{ ...valid.packages[0], entry: 'lib/index.js' }] })[0]).toContain('src/ path')
  })

  it('renders package rows', () => {
    expect(renderPluginPackages(valid)).toContain('| `@demo/plugin` | plugin | `src/index.ts` |')
  })
})
