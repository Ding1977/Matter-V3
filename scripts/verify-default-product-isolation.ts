import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { loadProductConfig, type ProductConfig } from './lib/product-config.ts'
import { runtimeDependencies, type PackageInfo } from './lib/packages.ts'

const GATE = 'verify-default-product-isolation'

/** Find default-product packages that reach an experimental package through workspace deps. */
export function checkDefaultIsolation(packages: PackageInfo[], config: ProductConfig): string[] {
  const byName = new Map(packages.map(pkg => [pkg.manifest.name ?? '', pkg]))
  const errors: string[] = []
  for (const pkg of packages) {
    const name = pkg.manifest.name ?? ''
    if (config.products[name] !== 'default') continue
    const queue: string[] = [name]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const current = queue.shift()
      if (current === undefined || seen.has(current)) continue
      seen.add(current)
      const currentPkg = byName.get(current)
      if (currentPkg === undefined) continue
      for (const dependency of Object.keys(runtimeDependencies(currentPkg.manifest))) {
        if (config.products[dependency] === 'experimental') {
          errors.push(`${pkg.rel}: default product reaches experimental ${dependency}`)
          continue
        }
        if (byName.has(dependency)) queue.push(dependency)
      }
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const config = loadProductConfig()
  if (config === null) {
    console.error(`${GATE}: scripts/product-classification.json absent; package gates skipped`)
    process.exit(2)
  }
  return report(GATE, checkDefaultIsolation(packages, config))
}

if (isMain(import.meta.url)) run()
