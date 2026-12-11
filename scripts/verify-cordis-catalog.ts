import { isMain } from './lib/cli.ts'
import { runCatalog, type CatalogSpec } from './lib/catalog-specs.ts'

/** Cordis catalog specification. */
export const SPEC: CatalogSpec = {
  gate: 'verify-cordis-catalog',
  title: 'Cordis catalog',
  source: 'cordis-catalog.json',
  output: 'cordis-catalog.md',
  itemsKey: 'services',
  columns: [
    { header: 'Service', value: row => `\`${String(row.name ?? '')}\`` },
    { header: 'Owner', value: row => `\`${String(row.owner ?? '')}\`` },
  ],
}

/** Run the gate. */
export function run(): never {
  return runCatalog(SPEC)
}

if (isMain(import.meta.url)) run()
