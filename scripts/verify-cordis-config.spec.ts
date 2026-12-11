import { describe, expect, it } from 'vitest'
import { checkCordisConfig } from './verify-cordis-config.ts'

const names = new Set(['@demo/plugin'])

describe('verify-cordis-config', () => {
  it('accepts a workspace plugin', () => {
    expect(checkCordisConfig([{ id: 'demo', package: '@demo/plugin', config: { enabled: true } }], names)).toEqual([])
  })

  it('rejects an unknown package', () => {
    expect(checkCordisConfig([{ id: 'demo', package: '@demo/missing' }], names)[0]).toContain('not in the workspace')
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
})
