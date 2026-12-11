import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles } from './lib/packages.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-config-source-ownership'
const DEFAULT_CONFIG = 'scripts/config-ownership.json'

/** Config keys read by one source text. */
export function extractConfigKeys(text: string): string[] {
  const keys = new Set<string>()
  const pattern = /(?:ctx\.config|config)(?:\.get\(\s*|\[\s*)['"]([^'"]+)['"]/g
  for (const match of text.matchAll(pattern)) keys.add(match[1])
  return [...keys].sort()
}

/** Every read key must have a declared owner. */
export function checkOwnership(keys: string[], owners: Record<string, string>): string[] {
  const errors: string[] = []
  for (const key of keys) {
    const owner = owners[key]
    if (owner === undefined) errors.push(`config key ${key} has no declared owner`)
    else if (owner.trim() === '') errors.push(`config key ${key} has an empty owner`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.CONFIG_OWNERSHIP ?? DEFAULT_CONFIG
  const configPath = join(root, rel)
  if (!existsSync(configPath)) {
    console.error(`${GATE}: ${rel} absent; config ownership lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as { keys?: Record<string, string> }
  if (config.keys === undefined || typeof config.keys !== 'object') {
    console.error(`${GATE}: ${rel} must contain a keys object`)
    process.exit(1)
  }
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  for (const pkg of packages) {
    for (const file of sourceFiles(pkg)) {
      const reads = extractConfigKeys(readFileSync(file, 'utf8'))
      for (const error of checkOwnership(reads, config.keys)) violations.push(`${pkg.rel}: ${error}`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
