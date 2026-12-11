import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { loadProductConfig, type ProductRole } from './lib/product-config.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-product-use'
const ROLES = new Set<ProductRole>(['default', 'experimental', 'internal'])

/** Validate that every package and config entry has one valid product role. */
export function checkProductUse(
  packages: PackageInfo[],
  config: { products: Record<string, string> },
): string[] {
  const errors: string[] = []
  const names = new Set(packages.map(pkg => pkg.manifest.name ?? '').filter(Boolean))
  for (const pkg of packages) {
    const name = pkg.manifest.name ?? ''
    const role = config.products[name]
    if (role === undefined) {
      errors.push(`${pkg.rel}: package is not classified`)
      continue
    }
    if (!ROLES.has(role as ProductRole)) errors.push(`${pkg.rel}: invalid product role ${JSON.stringify(role)}`)
  }
  for (const name of Object.keys(config.products)) {
    if (!names.has(name)) errors.push(`config classifies unknown package ${name}`)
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
  return report(GATE, checkProductUse(packages, config))
}

if (isMain(import.meta.url)) run()
