import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-repository'

/** Validate a publishable package's repository field. */
export function checkRepository(pkg: PackageInfo): string[] {
  if (pkg.manifest.private === true) return []
  const repository = pkg.manifest.repository
  if (repository === undefined) return [`${pkg.rel}: publishable package needs repository`]
  const url = typeof repository === 'string' ? repository : repository.url
  if (typeof url !== 'string' || url.trim() === '') return [`${pkg.rel}: repository needs a url`]
  if (!/^(?:git\+https:\/\/|https:\/\/|git@)/.test(url)) return [`${pkg.rel}: repository url ${JSON.stringify(url)} is not a git URL`]
  if (typeof repository === 'object' && repository.type !== 'git') return [`${pkg.rel}: repository.type must be "git"`]
  return []
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const publishable = packages.filter(pkg => pkg.manifest.private !== true)
  if (publishable.length === 0) {
    console.error(`${GATE}: no publishable packages found; repository lane skipped`)
    process.exit(2)
  }
  return report(GATE, publishable.flatMap(checkRepository))
}

if (isMain(import.meta.url)) run()
