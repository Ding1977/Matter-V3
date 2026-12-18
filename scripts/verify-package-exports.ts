import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus, exportsKeys, exportsTargets, typesTargets } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-exports'

/** Validate package exports and their consistency with main/types. */
export function checkPackageExports(pkg: PackageInfo, exists: (path: string) => boolean = existsSync): string[] {
  const errors: string[] = []
  const exportsField = pkg.manifest.exports
  if (exportsField === undefined) {
    if (pkg.manifest.private !== true) errors.push(`${pkg.rel}: publishable package needs exports`)
    return errors
  }
  const keys = exportsKeys(exportsField)
  for (const key of keys) {
    if (!key.startsWith('.')) errors.push(`${pkg.rel}: export key ${JSON.stringify(key)} must start with "."`)
    if (key !== '.' && !key.startsWith('./')) errors.push(`${pkg.rel}: export key ${JSON.stringify(key)} must be "." or "./subpath"`)
  }
  const targets = exportsTargets(exportsField)
  if (targets.length === 0) errors.push(`${pkg.rel}: exports has no targets`)
  for (const target of targets) {
    if (!target.startsWith('./') || target.includes('..')) {
      errors.push(`${pkg.rel}: export target ${JSON.stringify(target)} must stay inside the package`)
      continue
    }
    if (target.includes('*')) {
      if (!exists(join(pkg.dir, target.slice(0, target.indexOf('*'))))) {
        errors.push(`${pkg.rel}: export target ${target} does not exist`)
      }
    } else if (!exists(join(pkg.dir, target))) {
      errors.push(`${pkg.rel}: export target ${target} does not exist`)
    }
  }
  const rootTargets = keys.includes('.') ? exportsTargets((exportsField as Record<string, unknown>)['.']) : []
  if (typeof pkg.manifest.main === 'string' && rootTargets.length > 0 && !rootTargets.includes(pkg.manifest.main)) {
    errors.push(`${pkg.rel}: main ${pkg.manifest.main} is not the root export target`)
  }
  const declaredTypes = typesTargets(exportsField)
  if (typeof (pkg.manifest as Record<string, unknown>).types === 'string') {
    const types = String((pkg.manifest as Record<string, unknown>).types)
    if (!declaredTypes.includes(types)) errors.push(`${pkg.rel}: types ${types} is not the root types export target`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const exported = packages.filter(pkg => pkg.manifest.exports !== undefined)
  if (exported.length === 0) {
    console.error(`${GATE}: no package exports found; package exports lane skipped`)
    process.exit(2)
  }
  return report(GATE, exported.flatMap(pkg => checkPackageExports(pkg)))
}

if (isMain(import.meta.url)) run()
