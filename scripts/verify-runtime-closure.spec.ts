import { describe, expect, it } from 'vitest'
import type { PackageInfo } from './lib/packages.ts'
import { checkRuntimeClosure } from './verify-runtime-closure.ts'

const core: PackageInfo = {
  dir: '/p/core',
  rel: 'core',
  manifest: { name: '@demo/core', exports: { '.': './src/index.ts' } },
}
const app: PackageInfo = {
  dir: '/p/app',
  rel: 'app',
  manifest: { name: '@demo/app', exports: { '.': './src/index.ts' } },
}

describe('verify-runtime-closure', () => {
  it('accepts a root import of an exported package', () => {
    const files = [{ path: '/p/app/src/index.ts', text: "import { core } from '@demo/core'\n" }]
    expect(checkRuntimeClosure(app, [core, app], files, () => true)).toEqual([])
  })

  it('rejects an undeclared subpath', () => {
    const files = [{ path: '/p/app/src/index.ts', text: "import { core } from '@demo/core/src/internal'\n" }]
    expect(checkRuntimeClosure(app, [core, app], files, () => true)[0]).toContain('undeclared subpath')
  })

  it('accepts a declared subpath whose target exists', () => {
    const extra: PackageInfo = {
      dir: '/p/extra',
      rel: 'extra',
      manifest: { name: '@demo/extra', exports: { './feature': { types: './lib/feature.d.ts', import: './lib/feature.js' } } },
    }
    const files = [{ path: '/p/app/src/index.ts', text: "import { feature } from '@demo/extra/feature'\n" }]
    expect(checkRuntimeClosure(app, [extra, app], files, () => true)).toEqual([])
  })

  it('rejects a declared subpath with a missing target', () => {
    const extra: PackageInfo = {
      dir: '/p/extra',
      rel: 'extra',
      manifest: { name: '@demo/extra', exports: { './feature': './lib/feature.js' } },
    }
    const files = [{ path: '/p/app/src/index.ts', text: "import { feature } from '@demo/extra/feature'\n" }]
    expect(checkRuntimeClosure(app, [extra, app], files, () => false).some(error => error.includes('missing export target'))).toBe(true)
  })

  it('resolves wildcard exports', () => {
    const wildcard: PackageInfo = {
      dir: '/p/wild',
      rel: 'wild',
      manifest: { name: '@demo/wild', exports: { './*': './lib/*.js' } },
    }
    const files = [{ path: '/p/app/src/index.ts', text: "import { x } from '@demo/wild/thing'\n" }]
    expect(checkRuntimeClosure(app, [wildcard, app], files, () => true)).toEqual([])
  })

  it('rejects a missing relative import', () => {
    const files = [{ path: '/p/app/src/index.ts', text: "import './missing'\n" }]
    const exists = (path: string): boolean => path.replaceAll('\\', '/').endsWith('/src/index.ts')
    expect(checkRuntimeClosure(app, [core, app], files, exists)[0]).toContain('does not resolve')
  })
})
