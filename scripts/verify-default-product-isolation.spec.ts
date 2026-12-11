import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import type { ProductConfig } from './lib/product-config.ts'
import { checkDefaultIsolation } from './verify-default-product-isolation.ts'

function pkg(name: string, dependencies: Record<string, string> = {}): PackageInfo {
  return { dir: `/p/${name}`, rel: name, manifest: { name, dependencies } }
}

const config: ProductConfig = {
  products: {
    '@demo/app': 'default',
    '@demo/core': 'default',
    '@demo/exp': 'experimental',
    '@demo/internal': 'internal',
  },
}

describe('verify-default-product-isolation', () => {
  it('accepts a default product without experimental dependencies', () => {
    expect(checkDefaultIsolation([pkg('@demo/app', { '@demo/core': 'workspace:*' }), pkg('@demo/core')], config)).toEqual([])
  })

  it('rejects a direct experimental dependency', () => {
    expect(checkDefaultIsolation([pkg('@demo/app', { '@demo/exp': 'workspace:*' }), pkg('@demo/exp')], config)[0]).toContain('reaches experimental')
  })

  it('rejects a transitive experimental dependency', () => {
    const packages = [
      pkg('@demo/app', { '@demo/core': 'workspace:*' }),
      pkg('@demo/core', { '@demo/exp': 'workspace:*' }),
      pkg('@demo/exp'),
    ]
    expect(checkDefaultIsolation(packages, config)[0]).toContain('reaches experimental')
  })

  it('allows an internal package to depend on experimental', () => {
    expect(checkDefaultIsolation([pkg('@demo/internal', { '@demo/exp': 'workspace:*' }), pkg('@demo/exp')], config)).toEqual([])
  })
})
