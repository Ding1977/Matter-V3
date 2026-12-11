import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import type { ProductConfig } from './lib/product-config.ts'
import { checkProductUse } from './verify-product-use.ts'

const packages: PackageInfo[] = [
  { dir: '/p/app', rel: 'app', manifest: { name: '@demo/app' } },
  { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core' } },
]
const config: ProductConfig = { products: { '@demo/app': 'default', '@demo/core': 'internal' } }

describe('verify-product-use', () => {
  it('accepts fully classified packages', () => {
    expect(checkProductUse(packages, config)).toEqual([])
  })

  it('rejects an unclassified package', () => {
    expect(checkProductUse([...packages, { dir: '/p/x', rel: 'x', manifest: { name: '@demo/x' } }], config)[0]).toContain('not classified')
  })

  it('rejects an unknown config entry', () => {
    expect(checkProductUse(packages, { products: { ...config.products, '@demo/gone': 'default' } })[0]).toContain('unknown package')
  })

  it('rejects an invalid role', () => {
    expect(checkProductUse(packages, { products: { '@demo/app': 'beta', '@demo/core': 'internal' } })[0]).toContain('invalid product role')
  })
})
