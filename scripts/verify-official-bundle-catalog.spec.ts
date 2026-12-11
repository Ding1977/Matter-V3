import { describe, expect, it } from 'vitest'
import { checkOfficialBundles, renderOfficialBundles } from './verify-official-bundle-catalog.ts'

const valid = { bundles: [{ name: 'base', packages: ['@demo/core'] }] }

describe('verify-official-bundle-catalog', () => {
  it('accepts a valid bundle', () => {
    expect(checkOfficialBundles(valid)).toEqual([])
  })

  it('rejects an unscoped package', () => {
    expect(checkOfficialBundles({ bundles: [{ name: 'base', packages: ['core'] }] })[0]).toContain('must be scoped')
  })

  it('rejects duplicate bundles', () => {
    expect(checkOfficialBundles({ bundles: [valid.bundles[0], valid.bundles[0]] })[0]).toContain('duplicate bundle')
  })

  it('renders bundle rows', () => {
    expect(renderOfficialBundles(valid)).toContain('| `base` | `@demo/core` |')
  })
})
