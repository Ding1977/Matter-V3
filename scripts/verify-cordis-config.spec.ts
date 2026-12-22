import { describe, expect, it } from 'vitest'
import { checkCordisConfig, normalizeRows, pluginNames } from './verify-cordis-config.ts'

const names = new Set(['@demo/plugin'])

describe('verify-cordis-config', () => {
  it('accepts a workspace plugin', () => {
    expect(checkCordisConfig([{ id: 'demo', package: '@demo/plugin', config: { enabled: true } }], names)).toEqual([])
  })

  it('rejects an unknown package', () => {
    expect(checkCordisConfig([{ id: 'demo', package: '@demo/missing' }], names)[0]).toContain('not in the workspace')
  })

  it('accepts a JavaScript subpath exported by a workspace package', () => {
    const subpaths = pluginNames([{ manifest: {
      name: '@demo/plugin',
      exports: { '.': './lib/index.js', './models-admin': { types: './lib/models-admin.d.ts', default: './lib/models-admin.js' }, './icon': './icon.svg' },
    } }])
    expect(subpaths).toEqual(new Set(['@demo/plugin', '@demo/plugin/models-admin']))
    expect(checkCordisConfig([{ id: 'models-admin', package: '@demo/plugin/models-admin' }], subpaths)).toEqual([])
  })

  it('rejects a duplicate id', () => {
    const plugins = [
      { id: 'demo', package: '@demo/plugin' },
      { id: 'demo', package: '@demo/plugin' },
    ]
    expect(checkCordisConfig(plugins, names)[0]).toContain('duplicate plugin id')
  })

  it('rejects a non-object config', () => {
    expect(checkCordisConfig([{ id: 'demo', package: '@demo/plugin', config: 'x' }], names)[0]).toContain('config must be an object')
  })

  it('normalizes DSH bundle patch insert rows', () => {
    const rows = normalizeRows([{ insert: [{ id: 'demo', name: '@demo/plugin', config: { enabled: true } }] }])
    expect(rows).toEqual([{ id: 'demo', package: '@demo/plugin', config: { enabled: true } }])
    expect(checkCordisConfig(rows ?? [], names)).toEqual([])
  })
})
