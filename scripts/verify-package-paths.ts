import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { exportsKeys, exportsTargets, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-paths'

/** Validate a package's directory name and export targets. */
export function checkPackagePath(pkg: PackageInfo, exists: (path: string) => boolean = existsSync): string[] {
  const errors: string[] = []
  const name = pkg.manifest.name ?? ''
  const segment = name.split('/').at(-1) ?? ''
  const expected = segment.startsWith('dsh-') ? segment.slice(4) : segment
  if (expected !== '' && expected !== basename(pkg.rel)) {
    errors.push(`directory ${basename(pkg.rel)} does not match package name ${name}`)
  }
  for (const key of exportsKeys(pkg.manifest.exports)) {
    if (!key.startsWith('.')) errors.push(`export key ${JSON.stringify(key)} must start with "."`)
  }
  for (const target of exportsTargets(pkg.manifest.exports)) {
    if (!target.startsWith('./') || target.includes('..')) {
      errors.push(`export target ${JSON.stringify(target)} must stay inside the package`)
      continue
    }
    if (target.includes('/src/') || target.startsWith('./src/')) {
      if (!exists(join(pkg.dir, target))) errors.push(`export target ${target} does not exist`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations = packages.flatMap(pkg =>
    checkPackagePath(pkg).map(error => `${pkg.rel}: ${error}`))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
