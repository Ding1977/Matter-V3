import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkTsconfig } from './verify-tsconfig-paths.ts'

const pkg: PackageInfo = { dir: '/p/core', rel: 'core', manifest: { name: '@demo/core' } }
const valid = JSON.stringify({ compilerOptions: { paths: { '@demo/*': ['./src/*'] } } })

describe('verify-tsconfig-paths', () => {
  it('accepts an in-package path alias', () => {
    expect(checkTsconfig(pkg, () => valid, () => true)).toEqual([])
  })

  it('skips a package without tsconfig', () => {
    expect(checkTsconfig(pkg, () => null)).toEqual([])
  })

  it('rejects an escaping path target', () => {
    const text = JSON.stringify({ compilerOptions: { paths: { '@demo/*': ['../src/*'] } } })
    expect(checkTsconfig(pkg, () => text, () => true)[0]).toContain('inside the package')
  })

  it('rejects a missing path target', () => {
    expect(checkTsconfig(pkg, () => valid, () => false)[0]).toContain('does not exist')
  })
})
