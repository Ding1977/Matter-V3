import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-meta'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Validate one package manifest's required metadata. */
export function checkManifest(manifest: PackageInfo['manifest']): string[] {
  const errors: string[] = []
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') errors.push('missing name')
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) errors.push('version must be semver')
  if (typeof manifest.license !== 'string' || manifest.license.trim() === '') errors.push('missing license')
  if (manifest.type !== 'module') errors.push('type must be "module"')
  const exported = manifest.exports !== null && typeof manifest.exports === 'object' && Object.keys(manifest.exports).length > 0
  if (manifest.private !== true && !exported) errors.push('publishable package needs exports or private: true')
  if (manifest.private !== true && !Array.isArray(manifest.files)) errors.push('publishable package needs files')
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations = packages.flatMap(pkg =>
    checkManifest(pkg.manifest).map(error => `${pkg.rel}/package.json: ${error}`))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
