import { describe, expect, it } from 'vitest'
import { checkTypertArtifacts, type TypertArtifactView } from './verify-typert-artifacts.ts'

const ARTIFACT: TypertArtifactView = {
  package: '@matter/demo-controller',
  packageRoot: 'packages/api/demo-controller',
  face: 'host',
  js: 'export const host = true\n',
  dts: 'export declare const host: true\n',
  remote: {
    js: 'export const remote = true\n',
    dts: 'export declare const remote: true\n',
    dtsMap: '{"version":3}\n',
  },
}

function expected(artifact: TypertArtifactView = ARTIFACT): Map<string, string> {
  const base = `${artifact.packageRoot}/lib`
  const files = new Map<string, string>([
    [`${base}/typert.${artifact.face}.js`, artifact.js],
    [`${base}/typert.${artifact.face}.d.ts`, artifact.dts],
  ])
  if (artifact.remote !== undefined) {
    files.set(`${base}/typert.remote-client.js`, artifact.remote.js)
    files.set(`${base}/typert.remote-client.d.ts`, artifact.remote.dts)
    files.set(`${base}/typert.remote-client.d.ts.map`, artifact.remote.dtsMap)
  }
  return files
}

function reader(files: Map<string, string>): (path: string) => string | undefined {
  return (path) => files.get(path)
}

describe('verify-typert-artifacts', () => {
  it('passes when all generated files match the pass', () => {
    expect(checkTypertArtifacts([ARTIFACT], reader(expected()))).toEqual([])
  })

  it('fails on a hand-edited generated file', () => {
    const files = expected()
    files.set('packages/api/demo-controller/lib/typert.host.js', 'export const host = "hand edit"\n')
    expect(checkTypertArtifacts([ARTIFACT], reader(files))[0]).toContain('stale or hand-edited')
  })

  it('fails on a missing generated file', () => {
    const files = expected()
    files.delete('packages/api/demo-controller/lib/typert.remote-client.d.ts')
    expect(checkTypertArtifacts([ARTIFACT], reader(files))[0]).toContain('missing generated file')
  })

  it('fails when a host artifact without Remote output leaves stale Remote files', () => {
    const artifact = { ...ARTIFACT, remote: undefined }
    const files = expected()
    expect(checkTypertArtifacts([artifact], reader(files)).join('\n')).toContain('stale Remote artifact')
  })
})
