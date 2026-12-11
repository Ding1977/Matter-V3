import { describe, expect, it } from 'vitest'
import { buildDiagnostics, checkBuildConfig } from './verify-build.ts'

const valid = {
  compilerOptions: {
    noEmit: false,
    rewriteRelativeImportExtensions: true,
    allowImportingTsExtensions: true,
    outDir: 'dist',
  },
}

describe('verify-build', () => {
  it('accepts an emitting build config', () => {
    expect(checkBuildConfig(valid)).toEqual([])
  })

  it('rejects noEmit', () => {
    expect(checkBuildConfig({ compilerOptions: { ...valid.compilerOptions, noEmit: true } })[0]).toContain('noEmit')
  })

  it('rejects a missing import-rewrite flag', () => {
    expect(checkBuildConfig({ compilerOptions: { ...valid.compilerOptions, rewriteRelativeImportExtensions: false } })[0])
      .toContain('rewriteRelativeImportExtensions')
  })

  it('rejects an empty outDir', () => {
    expect(checkBuildConfig({ compilerOptions: { ...valid.compilerOptions, outDir: '' } })[0]).toContain('outDir')
  })

  it('rejects a missing allowImportingTsExtensions', () => {
    expect(checkBuildConfig({ compilerOptions: { ...valid.compilerOptions, allowImportingTsExtensions: false } })[0])
      .toContain('allowImportingTsExtensions')
  })

  it('extracts TypeScript diagnostics', () => {
    expect(buildDiagnostics('src/a.ts(1,1): error TS1005: boom\nok\n')).toEqual(['src/a.ts(1,1): error TS1005: boom'])
  })

  it('returns no diagnostics for clean output', () => {
    expect(buildDiagnostics('clean')).toEqual([])
  })
})
