import { describe, expect, it } from 'vitest'
import { checkWorkspaceConfig } from './verify-workspace-config.ts'

const valid = { private: true, packageManager: 'pnpm@10.34.9', engines: { node: '>=24' } }

describe('verify-workspace-config', () => {
  it('accepts a valid root manifest', () => {
    expect(checkWorkspaceConfig(valid)).toEqual([])
  })

  it('rejects a non-private root', () => {
    expect(checkWorkspaceConfig({ ...valid, private: false })[0]).toContain('must be private')
  })

  it('rejects a non-pnpm packageManager', () => {
    expect(checkWorkspaceConfig({ ...valid, packageManager: 'npm@10' })[0]).toContain('pnpm@')
  })

  it('rejects a missing engines.node', () => {
    expect(checkWorkspaceConfig({ ...valid, engines: undefined })[0]).toContain('engines.node')
  })
})
