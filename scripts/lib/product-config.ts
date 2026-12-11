import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './repo-files.ts'

/** Product roles a workspace package can declare. */
export type ProductRole = 'default' | 'experimental' | 'internal'

/** Product classification loaded from `scripts/product-classification.json`. */
export interface ProductConfig {
  products: Record<string, ProductRole>
}

const CONFIG = 'scripts/product-classification.json'

/** Load the product classification, or null when it is absent. */
export function loadProductConfig(): ProductConfig | null {
  const packagesRoot = process.env.PACKAGES_ROOT ?? 'packages'
  const local = join(root, packagesRoot, 'product-classification.json')
  const path = existsSync(local) ? local : join(root, CONFIG)
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8')) as ProductConfig
}
