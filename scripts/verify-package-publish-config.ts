import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-publish-config'

/** Publishable packages must publish with public access. */
export function checkPublishConfig(pkg: PackageInfo): string[] {
  if (pkg.manifest.private === true) return []
  const config = pkg.manifest.publishConfig
  if (config === undefined) return [`${pkg.rel}: publishable package needs publishConfig`]
  if (config.access !== 'public' && config.access !== 'restricted') {
    return [`${pkg.rel}: publishConfig.access must be "public" or "restricted"`]
  }
  if (config.access !== 'public') return [`${pkg.rel}: scoped demo packages must publish with public access`]
  return []
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const publishable = packages.filter(pkg => pkg.manifest.private !== true)
  if (publishable.length === 0) {
    console.error(`${GATE}: no publishable packages found; publish config lane skipped`)
    process.exit(2)
  }
  return report(GATE, publishable.flatMap(checkPublishConfig))
}

if (isMain(import.meta.url)) run()
