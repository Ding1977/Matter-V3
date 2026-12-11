import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { tscArgs } from './lib/tsc.ts'

const GATE = 'verify-source-compat-smokes'
const COMPAT_ROOT = process.env.COMPAT_ROOT ?? 'compat'
const PUBLIC_IMPORT = /from\s+['"][^'"]*(?:contracts|scripts)\/[^'"]+['"]/

/** One committed consumer snapshot. */
export interface CompatSnapshot {
  file: string
  text: string
}

/** Snapshot project settings a compat smoke needs. */
export interface CompatConfig {
  compilerOptions?: Record<string, unknown>
  include?: unknown
}

/** Every snapshot must exercise a public module without suppressing errors. */
export function checkSnapshotSources(snapshots: CompatSnapshot[]): string[] {
  const errors: string[] = []
  if (snapshots.length === 0) errors.push('compat snapshots are empty; the lane would be vacuous')
  for (const snapshot of snapshots) {
    if (snapshot.text.trim() === '') errors.push(`${snapshot.file}: snapshot is empty`)
    if (!PUBLIC_IMPORT.test(snapshot.text)) {
      errors.push(`${snapshot.file}: snapshot imports no public contracts or scripts module`)
    }
    if (/@ts-(?:ignore|expect-error)/.test(snapshot.text)) {
      errors.push(`${snapshot.file}: snapshot suppresses type errors; compatibility would not be checked`)
    }
  }
  return errors
}

/** The compat project must typecheck without emitting. */
export function checkCompatConfig(config: CompatConfig): string[] {
  const options = config.compilerOptions ?? {}
  const errors: string[] = []
  if (options.noEmit !== true) errors.push('compilerOptions.noEmit must be true')
  if (options.allowImportingTsExtensions !== true) {
    errors.push('compilerOptions.allowImportingTsExtensions must be true for .ts-suffixed imports')
  }
  if (!Array.isArray(config.include) || !config.include.some(pattern => String(pattern).includes('snapshots'))) {
    errors.push('include must cover snapshots/**/*.ts')
  }
  return errors
}

/** TypeScript diagnostics from compiler output. */
export function compileDiagnostics(output: string): string[] {
  return output
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .filter(line => /\berror TS\d+/.test(line))
}

/** Run the gate. */
export function run(): never {
  const compatDir = join(root, COMPAT_ROOT)
  const snapshotsDir = join(compatDir, 'snapshots')
  if (!existsSync(snapshotsDir)) {
    console.error(`${GATE}: ${COMPAT_ROOT}/snapshots/ absent; source compatibility lane skipped`)
    process.exit(2)
  }
  const files = readdirSync(snapshotsDir).filter(file => file.endsWith('.ts')).sort()
  if (files.length === 0) {
    console.error(`${GATE}: no snapshots under ${COMPAT_ROOT}/snapshots/; source compatibility lane skipped`)
    process.exit(2)
  }
  const configPath = join(compatDir, 'tsconfig.json')
  if (!existsSync(configPath)) {
    console.error(`${GATE}: ${COMPAT_ROOT}/tsconfig.json absent; source compatibility lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as CompatConfig
  const configErrors = checkCompatConfig(config)
  if (configErrors.length > 0) return report(GATE, configErrors)
  const sources = files.map(file => ({
    file: `${COMPAT_ROOT}/snapshots/${file}`,
    text: readFileSync(join(snapshotsDir, file), 'utf8'),
  }))
  const sourceErrors = checkSnapshotSources(sources)
  if (sourceErrors.length > 0) return report(GATE, sourceErrors)
  const [bin, ...args] = tscArgs(['-p', configPath])
  const result = spawnSync(bin, args, { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) {
    const diagnostics = compileDiagnostics(output)
    const detail = diagnostics.length > 0 ? diagnostics.slice(0, 20) : output.trim().split('\n').slice(-20)
    return report(GATE, ['snapshot compilation failed', ...detail])
  }
  return report(GATE, [])
}

if (isMain(import.meta.url)) run()
