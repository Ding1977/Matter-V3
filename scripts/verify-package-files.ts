import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-files'

/** Validate a publishable package's files list and entries. */
export function checkPackageFiles(pkg: PackageInfo, exists: (path: string) => boolean = existsSync): string[] {
  if (pkg.manifest.private === true) return []
  const errors: string[] = []
  const files = pkg.manifest.files
  if (!Array.isArray(files) || files.length === 0) {
    errors.push(`${pkg.rel}: publishable package needs a non-empty files list`)
    return errors
  }
  const seen = new Set<string>()
  for (const entry of files) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      errors.push(`${pkg.rel}: files entries must be non-empty strings`)
      continue
    }
    if (entry.startsWith('/') || entry.includes('..')) errors.push(`${pkg.rel}: files entry ${entry} must stay inside the package`)
    if (seen.has(entry)) errors.push(`${pkg.rel}: duplicate files entry ${entry}`)
    seen.add(entry)
    if (!exists(join(pkg.dir, entry))) errors.push(`${pkg.rel}: files entry ${entry} does not exist`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const publishable = packages.filter(pkg => pkg.manifest.private !== true)
  if (publishable.length === 0) {
    console.error(`${GATE}: no publishable packages found; package files lane skipped`)
    process.exit(2)
  }
  return report(GATE, publishable.flatMap(pkg => checkPackageFiles(pkg)))
}

if (isMain(import.meta.url)) run()
