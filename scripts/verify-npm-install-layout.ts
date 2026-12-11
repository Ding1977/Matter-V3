import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { exportsTargets, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-npm-install-layout'

/** Validate the published file layout of one package. */
export function checkLayout(pkg: PackageInfo, exists: (path: string) => boolean = existsSync): string[] {
  if (pkg.manifest.private === true) return []
  const errors: string[] = []
  const files = pkg.manifest.files
  if (!Array.isArray(files) || files.length === 0) errors.push('publishable package needs a non-empty files list')
  const roots = Array.isArray(files) ? files.filter((item): item is string => typeof item === 'string') : []

  const targets = exportsTargets(pkg.manifest.exports)
  for (const target of targets) {
    if (!target.startsWith('./') || target.includes('..')) {
      errors.push(`export target ${target} must stay inside the package`)
      continue
    }
    const first = target.slice(2).split('/')[0]
    if (!roots.includes(first) && !roots.includes('*')) {
      errors.push(`export target ${target} is outside files ${JSON.stringify(roots)}`)
    }
    if (!exists(join(pkg.dir, target))) errors.push(`export target ${target} does not exist`)
  }
  for (const key of ['main', 'types'] as const) {
    const value = (pkg.manifest as Record<string, unknown>)[key]
    if (typeof value !== 'string') continue
    if (!value.startsWith('./')) errors.push(`${key} must start with "./"`)
    else if (!exists(join(pkg.dir, value))) errors.push(`${key} target ${value} does not exist`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations = packages.flatMap(pkg =>
    checkLayout(pkg).map(error => `${pkg.rel}: ${error}`))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
