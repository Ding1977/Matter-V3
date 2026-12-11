import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-version-sync'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Versions must be semver and identical across the workspace. */
export function checkVersionSync(packages: PackageInfo[]): string[] {
  const errors: string[] = []
  if (packages.length === 0) return ['workspace has no packages']
  let expected: string | null = null
  for (const pkg of packages) {
    const version = pkg.manifest.version
    if (typeof version !== 'string' || !SEMVER.test(version)) {
      errors.push(`${pkg.rel}: version must be semver`)
      continue
    }
    if (expected === null) expected = version
    else if (version !== expected) errors.push(`${pkg.rel}: version ${version} != ${expected}`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  return report(GATE, checkVersionSync(packages))
}

if (isMain(import.meta.url)) run()
