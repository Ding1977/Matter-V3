import { isMain } from './lib/cli.ts'
import { checkUniqueNames, runCatalog, type CatalogSpec } from './lib/catalog-specs.ts'

/** Persistence catalog specification. */
export const SPEC: CatalogSpec = {
  gate: 'verify-persistence-catalog',
  title: 'Persistence catalog',
  source: 'persistence-catalog.json',
  output: 'persistence-catalog.md',
  itemsKey: 'stores',
  columns: [
    { header: 'Store', value: row => `\`${String(row.name ?? '')}\`` },
    { header: 'Format', value: row => `\`${String(row.format ?? '')}\`` },
  ],
}

const FORMATS = new Set(['jsonl', 'json', 'yaml', 'sqlite'])

/** Validate persistence store names, formats, and uniqueness. */
export function checkPersistenceStores(rows: Record<string, unknown>[]): string[] {
  const errors = checkUniqueNames(rows, { label: 'store', pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/, hint: 'kebab-case' })
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (typeof row.format !== 'string' || !FORMATS.has(row.format)) {
      errors.push(`store ${name}: format must be one of ${[...FORMATS].join(', ')}`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  return runCatalog(SPEC, checkPersistenceStores)
}

if (isMain(import.meta.url)) run()
