import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-scripts'

/** Validate package script names and commands. */
export function checkPackageScripts(pkg: PackageInfo): string[] {
  const scripts = (pkg.manifest as { scripts?: Record<string, unknown> }).scripts
  if (scripts === undefined) return []
  const errors: string[] = []
  for (const [name, command] of Object.entries(scripts)) {
    if (!/^[a-z][a-z0-9]*(?::[a-z0-9]+)*$/.test(name)) errors.push(`${pkg.rel}: script ${JSON.stringify(name)} must be kebab/camel with colons`)
    if (typeof command !== 'string' || command.trim() === '') {
      errors.push(`${pkg.rel}: script ${name} must be a non-empty string`)
      continue
    }
    if (command.includes('../') || command.startsWith('/')) {
      errors.push(`${pkg.rel}: script ${name} must not escape the package`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const withScripts = packages.filter(pkg => (pkg.manifest as { scripts?: unknown }).scripts !== undefined)
  if (withScripts.length === 0) {
    console.error(`${GATE}: no package scripts found; package scripts lane skipped`)
    process.exit(2)
  }
  return report(GATE, withScripts.flatMap(checkPackageScripts))
}

if (isMain(import.meta.url)) run()
