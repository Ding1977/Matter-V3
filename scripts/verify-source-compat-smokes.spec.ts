import { describe, expect, it } from 'vitest'
import { checkCompatConfig, checkSnapshotSources, compileDiagnostics } from './verify-source-compat-smokes.ts'

const good = [{
  file: 'compat/snapshots/a.ts',
  text: "import type { ProviderContract } from '../../contracts/src/index.ts'\nexport const x: ProviderContract = {} as ProviderContract\n",
}]

const config = { compilerOptions: { noEmit: true, allowImportingTsExtensions: true }, include: ['snapshots/**/*.ts'] }

describe('verify-source-compat-smokes', () => {
  it('accepts a snapshot of a public contract', () => {
    expect(checkSnapshotSources(good)).toEqual([])
  })

  it('rejects an empty snapshot set', () => {
    expect(checkSnapshotSources([])[0]).toContain('vacuous')
  })

  it('rejects a snapshot without a public import', () => {
    expect(checkSnapshotSources([{ file: 'a.ts', text: 'export const x = 1\n' }])[0])
      .toContain('imports no public contracts or scripts module')
  })

  it('rejects suppressed type errors', () => {
    const snapshot = { file: 'a.ts', text: `${good[0].text}// @ts-expect-error\n` }
    expect(checkSnapshotSources([snapshot])[0]).toContain('suppresses type errors')
  })

  it('accepts a valid compat project', () => {
    expect(checkCompatConfig(config)).toEqual([])
  })

  it('rejects an emitting compat project', () => {
    expect(checkCompatConfig({ ...config, compilerOptions: { ...config.compilerOptions, noEmit: false } })[0])
      .toContain('noEmit')
  })

  it('rejects an include that misses the snapshots', () => {
    expect(checkCompatConfig({ ...config, include: ['src/**/*.ts'] })[0]).toContain('snapshots')
  })

  it('extracts compiler diagnostics', () => {
    expect(compileDiagnostics('a.ts(1,1): error TS1005: x\nok\n')).toEqual(['a.ts(1,1): error TS1005: x'])
  })
})
