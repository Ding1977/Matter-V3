/**
 * Generate this plugin's Typert host and Remote client artifacts.
 *
 * The workspace Typert generator analyzes packages under `<root>/packages`, so
 * this standalone plugin stages a temporary workspace containing a copy of its
 * sources and runs the official generator there. Generated files are copied
 * into `lib/`; the temporary directory is removed afterwards.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WorkspaceTypertGenerator, writeWorkspaceArtifacts } from '@deepseek-ai/dsh-typert-generator'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const packageJsonPath = join(pluginRoot, 'package.json')

/** Files emitted by the generator that this package publishes. */
const ARTIFACTS = [
  'typert.host.js',
  'typert.host.d.ts',
  'typert.remote-client.js',
  'typert.remote-client.d.ts',
  'typert.remote-client.d.ts.map',
]

function stageWorkspace() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'dsh-code-explainer-typert-'))
  const packageDir = join(workspaceRoot, 'packages', 'dsh-code-explainer')
  mkdirSync(packageDir, { recursive: true })
  copyFileSync(packageJsonPath, join(packageDir, 'package.json'))
  copyFileSync(join(pluginRoot, 'tsconfig.json'), join(packageDir, 'tsconfig.json'))
  cpSync(join(pluginRoot, 'src'), join(packageDir, 'src'), { recursive: true })
  mkdirSync(join(packageDir, 'locale'), { recursive: true })
  copyFileSync(
    join(pluginRoot, 'scripts', 'typert-protocol-shim.d.ts'),
    join(workspaceRoot, 'typert-protocol-shim.d.ts'),
  )
  writeFileSync(join(workspaceRoot, 'tsconfig.host.json'), `${JSON.stringify({
    compilerOptions: {
      target: 'ES2023',
      lib: ['ES2023'],
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noUncheckedIndexedAccess: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      types: ['node'],
      baseUrl: '.',
      paths: {
        '@deepseek-ai/dsh-typert-protocol': ['./typert-protocol-shim.d.ts'],
      },
    },
    references: [{ path: './packages/dsh-code-explainer/tsconfig.json' }],
  }, null, 2)}\n`)
  symlinkSync(join(pluginRoot, 'node_modules'), join(packageDir, 'node_modules'), 'dir')
  return { workspaceRoot, packageDir }
}

function main() {
  const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  const packageName = manifest.name
  if (typeof packageName !== 'string' || packageName.length === 0) {
    throw new Error('generate-typert: package.json has no package name')
  }

  const { workspaceRoot, packageDir } = stageWorkspace()
  try {
    const generator = new WorkspaceTypertGenerator(workspaceRoot, {
      checkDiagnostics: false,
      rejectBuildOutputs: true,
    })
    const artifacts = generator.generateContributors(['host'])
    if (artifacts.length === 0) {
      throw new Error(`generate-typert: no Typert contributor found for ${packageName}`)
    }
    writeWorkspaceArtifacts(workspaceRoot, artifacts)

    const outputDir = join(pluginRoot, 'lib')
    mkdirSync(outputDir, { recursive: true })
    for (const file of ARTIFACTS) {
      const source = join(packageDir, 'lib', file)
      if (!existsSync(source)) {
        throw new Error(`generate-typert: expected artifact ${file} was not emitted`)
      }
      copyFileSync(source, join(outputDir, file))
    }
    process.stdout.write(`generate-typert: wrote ${ARTIFACTS.length} artifact(s) for ${packageName}\n`)
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
}

main()
