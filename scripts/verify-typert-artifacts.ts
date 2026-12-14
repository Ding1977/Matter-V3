import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { findWorkspaceRoot, WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-typert-artifacts'
const REMOTE_FILES = ['typert.remote-client.js', 'typert.remote-client.d.ts', 'typert.remote-client.d.ts.map'] as const

/** The generated fields needed to compare artifacts with disk. */
export interface TypertArtifactView {
  readonly package: string
  readonly packageRoot: string
  readonly face: string
  readonly js: string
  readonly dts: string
  readonly remote?: { readonly js: string; readonly dts: string; readonly dtsMap: string }
}

/** One expected generated file. */
interface ExpectedFile {
  readonly path: string
  readonly content: string
}

/** Flatten one artifact into its expected package-local files. */
function expectedFiles(artifact: TypertArtifactView): ExpectedFile[] {
  const base = join(artifact.packageRoot, 'lib').replaceAll('\\', '/')
  const files: ExpectedFile[] = [
    { path: `${base}/typert.${artifact.face}.js`, content: artifact.js },
    { path: `${base}/typert.${artifact.face}.d.ts`, content: artifact.dts },
  ]
  if (artifact.remote !== undefined) {
    files.push(
      { path: `${base}/typert.remote-client.js`, content: artifact.remote.js },
      { path: `${base}/typert.remote-client.d.ts`, content: artifact.remote.dts },
      { path: `${base}/typert.remote-client.d.ts.map`, content: artifact.remote.dtsMap },
    )
  }
  return files
}

/**
 * Compare generator output with the files currently on disk without writing.
 * @param artifacts - fresh in-memory generator output.
 * @param read - repository-relative file reader; `undefined` when absent.
 * @returns violations naming missing, modified and unexpected generated files.
 */
export function checkTypertArtifacts(
  artifacts: readonly TypertArtifactView[],
  read: (path: string) => string | undefined,
): string[] {
  const errors: string[] = []
  for (const artifact of artifacts) {
    for (const file of expectedFiles(artifact)) {
      const actual = read(file.path)
      if (actual === undefined) {
        errors.push(`${artifact.package}: missing generated file ${file.path}; run the package generator`)
      } else if (actual !== file.content) {
        errors.push(`${artifact.package}: generated file ${file.path} is stale or hand-edited`)
      }
    }
    if (artifact.remote === undefined && artifact.face === 'host') {
      const base = join(artifact.packageRoot, 'lib').replaceAll('\\', '/')
      for (const name of REMOTE_FILES) {
        const path = `${base}/${name}`
        if (read(path) !== undefined) errors.push(`${artifact.package}: stale Remote artifact ${path} left behind`)
      }
    }
  }
  return errors
}

/** Run the gate without modifying generated files. */
export function run(): never {
  const workspaceRoot = findWorkspaceRoot(root)
  const generator = new WorkspaceTypertGenerator(workspaceRoot, { checkDiagnostics: false, rejectBuildOutputs: true })
  const artifacts = generator.generate(undefined, ['host'])
  if (artifacts.length === 0) return report(GATE, ['Typert generator returned no artifacts; generation scope is empty'])
  const read = (path: string): string | undefined => {
    const absolute = join(workspaceRoot, path)
    return existsSync(absolute) ? readFileSync(absolute, 'utf8') : undefined
  }
  return report(GATE, checkTypertArtifacts(artifacts, read))
}

if (isMain(import.meta.url)) run()
