import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkPackageScripts } from './verify-package-scripts.ts'

function pkg(scripts: Record<string, unknown>): PackageInfo {
  return { dir: '/p/app', rel: 'app', manifest: { name: '@demo/app', scripts } as PackageInfo['manifest'] }
}

describe('verify-package-scripts', () => {
  it('accepts valid scripts', () => {
    expect(checkPackageScripts(pkg({ build: 'tsc -p tsconfig.json', 'test:unit': 'vitest run' }))).toEqual([])
  })

  it('rejects an invalid script name', () => {
    expect(checkPackageScripts(pkg({ 'Build All': 'tsc' }))[0]).toContain('kebab/camel')
  })

  it('rejects an empty command', () => {
    expect(checkPackageScripts(pkg({ build: ' ' }))[0]).toContain('non-empty string')
  })

  it('rejects an escaping command', () => {
    expect(checkPackageScripts(pkg({ build: 'tsc -p ../tsconfig.json' }))[0]).toContain('must not escape')
  })

  it('skips packages without scripts', () => {
    expect(checkPackageScripts({ dir: '/p/app', rel: 'app', manifest: { name: '@demo/app' } })).toEqual([])
  })
})
