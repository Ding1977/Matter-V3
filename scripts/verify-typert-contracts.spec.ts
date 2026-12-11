import { describe, expect, it } from 'vitest'
import { checkContractConfig, checkDeclarations } from './verify-typert-contracts.ts'

const config = {
  compilerOptions: { composite: true, declaration: true, outDir: 'dist' },
  include: ['src/**/*.ts'],
}

const declarations = new Map([[
  'dist/index.d.ts',
  'export interface ProviderModelContract {}\nexport interface ProviderContract {}\n'
    + 'export interface ProviderDataContract {}\nexport declare const CONTRACT_VERSION: "1";\n',
]])

describe('verify-typert-contracts', () => {
  it('accepts a declaration-emitting project', () => {
    expect(checkContractConfig(config)).toEqual([])
  })

  it('rejects a non-composite project', () => {
    expect(checkContractConfig({ ...config, compilerOptions: { ...config.compilerOptions, composite: false } })[0])
      .toContain('composite')
  })

  it('rejects a project without declarations', () => {
    expect(checkContractConfig({ ...config, compilerOptions: { ...config.compilerOptions, declaration: false } })[0])
      .toContain('declaration')
  })

  it('rejects a missing outDir', () => {
    expect(checkContractConfig({ ...config, compilerOptions: { ...config.compilerOptions, outDir: '' } })[0])
      .toContain('outDir')
  })

  it('rejects an empty include list', () => {
    expect(checkContractConfig({ ...config, include: [] })[0]).toContain('include')
  })

  it('accepts declarations exporting the contract surface', () => {
    expect(checkDeclarations(declarations)).toEqual([])
  })

  it('rejects a build with no declarations', () => {
    expect(checkDeclarations(new Map())[0]).toContain('emitted no declaration files')
  })

  it('rejects an empty declaration file', () => {
    expect(checkDeclarations(new Map([['dist/empty.d.ts', '  ']])).join('\n')).toContain('declaration file is empty')
  })

  it('rejects declarations missing a contract symbol', () => {
    expect(checkDeclarations(new Map([['dist/index.d.ts', 'export interface ProviderContract {}']])).join('\n'))
      .toContain('do not export ProviderModelContract')
  })
})
