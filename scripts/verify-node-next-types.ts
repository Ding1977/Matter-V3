import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus, typesTargets } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-node-next-types'

/** Validate that a publishable package exposes existing `.d.ts` declarations. */
export function checkNodeNextTypes(
  pkg: PackageInfo,
  exists: (path: string) => boolean = existsSync,
  read: (path: string) => string = path => readFileSync(path, 'utf8'),
): string[] {
  if (pkg.manifest.private === true) return []
  const errors: string[] = []
  const declared = [
    ...typesTargets(pkg.manifest.exports),
    typeof (pkg.manifest as Record<string, unknown>).types === 'string'
      ? String((pkg.manifest as Record<string, unknown>).types)
      : '',
  ].filter(value => value !== '')
  if (declared.length === 0) errors.push('publishable package needs a types condition')
  for (const target of declared) {
    if (!target.endsWith('.d.ts')) {
      errors.push(`types target ${target} must end with .d.ts`)
      continue
    }
    const path = join(pkg.dir, target)
    if (!exists(path)) {
      errors.push(`types target ${target} does not exist`)
      continue
    }
    if (!/export\s+(?:declare\s+)?(?:const|let|var|function|class|interface|type|enum|\{|=)/.test(read(path))) {
      errors.push(`types target ${target} has no exports`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations = packages.flatMap(pkg =>
    checkNodeNextTypes(pkg).map(error => `${pkg.rel}: ${error}`))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
