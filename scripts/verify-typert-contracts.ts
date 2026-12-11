import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { tscArgs } from './lib/tsc.ts'

const GATE = 'verify-typert-contracts'
const PROJECT = process.env.CONTRACT_PROJECT ?? 'contracts/tsconfig.json'
const SYMBOLS = ['ProviderModelContract', 'ProviderContract', 'ProviderDataContract', 'CONTRACT_VERSION']

/** Contract project settings the gate needs to see. */
export interface ContractConfig {
  compilerOptions?: Record<string, unknown>
  include?: unknown
}

/** Validate that the contract project really emits declarations. */
export function checkContractConfig(config: ContractConfig): string[] {
  const options = config.compilerOptions ?? {}
  const errors: string[] = []
  if (options.composite !== true) errors.push('compilerOptions.composite must be true for a referenced project')
  if (options.declaration !== true) errors.push('compilerOptions.declaration must be true')
  if (typeof options.outDir !== 'string' || options.outDir.trim() === '') {
    errors.push('compilerOptions.outDir must be set')
  }
  if (!Array.isArray(config.include) || config.include.length === 0) {
    errors.push('include must list the contract sources')
  }
  return errors
}

/** Validate that emitted declarations exist and export the contract surface. */
export function checkDeclarations(files: Map<string, string>, symbols = SYMBOLS): string[] {
  const errors: string[] = []
  if (files.size === 0) errors.push('contract build emitted no declaration files')
  for (const [file, text] of files) {
    if (text.trim() === '') errors.push(`${file}: declaration file is empty`)
  }
  const combined = [...files.values()].join('\n')
  for (const symbol of symbols) {
    if (!combined.includes(symbol)) errors.push(`declarations do not export ${symbol}`)
  }
  return errors
}

/** Read every emitted declaration under the contract output directory. */
function readDeclarations(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (entry.endsWith('.d.ts')) files.set(path, readFileSync(path, 'utf8'))
    }
  }
  if (existsSync(dir)) walk(dir)
  return files
}

/** Run the gate. */
export function run(): never {
  const project = join(root, PROJECT)
  if (!existsSync(project)) {
    console.error(`${GATE}: ${PROJECT} absent; contract project lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(project, 'utf8')) as ContractConfig
  const configErrors = checkContractConfig(config)
  if (configErrors.length > 0) return report(GATE, configErrors)
  const outDir = join(dirname(project), String(config.compilerOptions?.outDir))
  rmSync(outDir, { recursive: true, force: true })
  rmSync(`${project}.tsbuildinfo`, { force: true })
  rmSync(join(dirname(project), 'tsconfig.tsbuildinfo'), { force: true })
  const [bin, ...args] = tscArgs(['--build', project])
  const result = spawnSync(bin, args, { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) {
    const diagnostics = output.split('\n').filter(line => /\berror TS\d+/.test(line))
    const detail = diagnostics.length > 0 ? diagnostics.slice(0, 20) : output.trim().split('\n').slice(-20)
    return report(GATE, ['contract project failed to build', ...detail])
  }
  return report(GATE, checkDeclarations(readDeclarations(outDir)))
}

if (isMain(import.meta.url)) run()
