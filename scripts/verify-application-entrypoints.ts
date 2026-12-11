import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageManifest } from './lib/packages.ts'

const GATE = 'verify-application-entrypoints'

/** Validate `main`, `bin`, and root exports of an application package. */
export function checkEntrypoints(
  file: string,
  manifest: PackageManifest,
  exists: (path: string) => boolean = existsSync,
  read: (path: string) => string = path => readFileSync(path, 'utf8'),
): string[] {
  const errors: string[] = []
  const base = file.replace(/[^/]+$/, '')
  const target = (value: string): string => `${base}${value}`

  if (typeof manifest.main === 'string') {
    if (!manifest.main.startsWith('./') || manifest.main.includes('..')) errors.push(`${file}: main must stay inside the package`)
    else if (!exists(target(manifest.main))) errors.push(`${file}: main ${manifest.main} does not exist`)
  }

  const bin = manifest.bin
  const bins = typeof bin === 'string' ? { default: bin } : (bin ?? {})
  for (const [name, value] of Object.entries(bins)) {
    if (typeof value !== 'string' || !value.startsWith('./') || value.includes('..')) {
      errors.push(`${file}: bin ${name} must stay inside the package`)
      continue
    }
    const path = target(value)
    if (!exists(path)) {
      errors.push(`${file}: bin ${name} ${value} does not exist`)
      continue
    }
    if (!read(path).startsWith('#!')) errors.push(`${file}: bin ${name} ${value} needs a shebang`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const apps = packages.filter(pkg => pkg.manifest.main !== undefined || pkg.manifest.bin !== undefined)
  if (apps.length === 0) {
    console.error(`${GATE}: no application entrypoints found; application entrypoint lane skipped`)
    process.exit(2)
  }
  return report(GATE, apps.flatMap(pkg => checkEntrypoints(join(pkg.dir, 'package.json'), pkg.manifest)))
}

if (isMain(import.meta.url)) run()
