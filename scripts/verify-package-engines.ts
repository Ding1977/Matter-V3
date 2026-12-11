import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-engines'

/** Validate a publishable package's Node engine range. */
export function checkEngines(pkg: PackageInfo): string[] {
  if (pkg.manifest.private === true) return []
  const node = pkg.manifest.engines?.node
  if (typeof node !== 'string' || node.trim() === '') return [`${pkg.rel}: publishable package needs engines.node`]
  const range = /^(?:(?:>=|<=|>|<|=|\^|~)?\d+(?:\.\d+){0,2})(?:\s+(?:>=|<=|>|<|=|\^|~)?\d+(?:\.\d+){0,2})*$/
  if (!range.test(node.trim())) {
    return [`${pkg.rel}: engines.node ${JSON.stringify(node)} is not a version range`]
  }
  return []
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const publishable = packages.filter(pkg => pkg.manifest.private !== true)
  if (publishable.length === 0) {
    console.error(`${GATE}: no publishable packages found; engines lane skipped`)
    process.exit(2)
  }
  return report(GATE, publishable.flatMap(checkEngines))
}

if (isMain(import.meta.url)) run()
