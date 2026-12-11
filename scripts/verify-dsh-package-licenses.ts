import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-dsh-package-licenses'
const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'MPL-2.0'])

/** Validate each package's declared license and LICENSE file. */
export function checkLicenses(
  packages: PackageInfo[],
  allowed: Set<string> = ALLOWED,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const errors: string[] = []
  for (const pkg of packages) {
    const license = pkg.manifest.license
    if (typeof license !== 'string' || license.trim() === '') {
      errors.push(`${pkg.rel}: missing license`)
      continue
    }
    if (!allowed.has(license)) errors.push(`${pkg.rel}: license ${license} is not allowed`)
    if (!exists(join(pkg.dir, 'LICENSE'))) errors.push(`${pkg.rel}: missing LICENSE file`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  return report(GATE, checkLicenses(packages))
}

if (isMain(import.meta.url)) run()
