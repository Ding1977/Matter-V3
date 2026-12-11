import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'
import { tscArgs } from './lib/tsc.ts'

const GATE = 'verify-build'
const CONFIG = process.env.BUILD_CONFIG ?? 'tsconfig.build.json'

/** The build tsconfig this gate validates before compiling. */
export interface BuildConfig {
  compilerOptions?: Record<string, unknown>
}

/** Build-config invariants that keep the emit lane honest. */
export function checkBuildConfig(config: BuildConfig): string[] {
  const options = config.compilerOptions ?? {}
  const errors: string[] = []
  if (options.noEmit !== false) errors.push('compilerOptions.noEmit must be false')
  if (options.rewriteRelativeImportExtensions !== true) {
    errors.push('compilerOptions.rewriteRelativeImportExtensions must be true so .ts-suffixed imports emit')
  }
  if (typeof options.outDir !== 'string' || options.outDir.trim() === '') {
    errors.push('compilerOptions.outDir must be set')
  }
  if (options.allowImportingTsExtensions !== true) {
    errors.push('compilerOptions.allowImportingTsExtensions must be true')
  }
  return errors
}

/** TypeScript diagnostics from compiler output. */
export function buildDiagnostics(output: string): string[] {
  return output
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .filter(line => /\berror TS\d+/.test(line))
}

/** Count emitted JavaScript files under a directory. */
function countEmitted(dir: string): number {
  if (!existsSync(dir)) return 0
  let count = 0
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) count += countEmitted(path)
    else if (entry.endsWith('.js')) count += 1
  }
  return count
}

/** Run the gate. */
export function run(): never {
  const configPath = isAbsolute(CONFIG) ? CONFIG : join(root, CONFIG)
  if (!existsSync(configPath)) {
    console.error(`${GATE}: ${CONFIG} absent; build lane skipped`)
    process.exit(2)
  }
  const sources = uniqueRepoFiles(['scripts/**/*.ts'])
    .filter(file => !file.endsWith('.spec.ts') && !file.includes('/__fixtures__/'))
  if (sources.length === 0) {
    console.error(`${GATE}: no TypeScript sources; build lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as BuildConfig
  const configErrors = checkBuildConfig(config)
  if (configErrors.length > 0) return report(GATE, configErrors)
  const outDir = join(root, String(config.compilerOptions?.outDir))
  rmSync(outDir, { recursive: true, force: true })
  const [bin, ...args] = tscArgs(['-p', configPath])
  const result = spawnSync(bin, args, { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) {
    const diagnostics = buildDiagnostics(output)
    const detail = diagnostics.length > 0 ? diagnostics.slice(0, 20) : output.trim().split('\n').slice(-20)
    return report(GATE, ['TypeScript build failed', ...detail])
  }
  const emitted = countEmitted(outDir)
  if (emitted === 0) return report(GATE, [`build emitted no JavaScript under ${String(config.compilerOptions?.outDir)}`])
  return report(GATE, [])
}

if (isMain(import.meta.url)) run()
