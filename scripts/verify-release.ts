import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { discoverPackages } from './lib/packages.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-release'
const REQUIRED_CHECKS = ['tag-matches-version', 'packages-published']
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Release verification configuration. */
export interface ReleaseConfig {
  version?: string
  packages?: string[]
  checks?: string[]
}

/** Validate a release manifest against the workspace package set. */
export function checkRelease(config: ReleaseConfig, workspaceNames: Set<string>): string[] {
  const errors: string[] = []
  if (typeof config.version !== 'string' || !SEMVER.test(config.version)) errors.push('version must be semver')
  const packages = config.packages ?? []
  if (packages.length === 0) errors.push('packages must not be empty')
  if (new Set(packages).size !== packages.length) errors.push('packages must be unique')
  for (const name of packages) {
    if (!workspaceNames.has(name)) errors.push(`release package ${name} is not in the workspace`)
  }
  const checks = new Set(config.checks ?? [])
  for (const required of REQUIRED_CHECKS) {
    if (!checks.has(required)) errors.push(`missing required check ${required}`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.RELEASE_CONFIG ?? 'release.json'
  const path = join(root, rel)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${rel} absent; release verification lane skipped`)
    process.exit(2)
  }
  const packagesRoot = process.env.PACKAGES_ROOT ?? 'packages'
  if (!existsSync(join(root, packagesRoot))) {
    console.error(`${GATE}: ${packagesRoot}/ absent; release verification lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(path, 'utf8')) as ReleaseConfig
  const names = new Set(discoverPackages(join(root, packagesRoot)).map(pkg => pkg.manifest.name ?? ''))
  return report(GATE, checkRelease(config, names))
}

if (isMain(import.meta.url)) run()
