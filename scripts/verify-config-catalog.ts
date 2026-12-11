import { isMain } from './lib/cli.ts'
import { runCatalog, type CatalogSpec } from './lib/catalog-specs.ts'

/** Config catalog specification. */
export const SPEC: CatalogSpec = {
  gate: 'verify-config-catalog',
  title: 'Config catalog',
  source: 'config-catalog.json',
  output: 'config-catalog.md',
  itemsKey: 'keys',
  columns: [
    { header: 'Key', value: row => `\`${String(row.key ?? '')}\`` },
    { header: 'Type', value: row => `\`${String(row.type ?? '')}\`` },
    { header: 'Default', value: row => `\`${String(row.default ?? '')}\`` },
  ],
}

const TYPES = new Set(['string', 'number', 'boolean', 'enum', 'object', 'array'])

/** Validate config key names, types, defaults, and uniqueness. */
export function checkConfigKeys(rows: Record<string, unknown>[]): string[] {
  const errors: string[] = []
  const keys = new Set<string>()
  for (const row of rows) {
    const key = typeof row.key === 'string' ? row.key : ''
    if (!/^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)*$/.test(key)) errors.push(`config key ${JSON.stringify(row.key)} must be dotted camelCase`)
    if (keys.has(key)) errors.push(`duplicate config key ${key}`)
    keys.add(key)
    if (typeof row.type !== 'string' || !TYPES.has(row.type)) errors.push(`config key ${key}: type must be one of ${[...TYPES].join(', ')}`)
    if (typeof row.default !== 'string' || row.default.trim() === '') errors.push(`config key ${key}: default must be non-empty`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  return runCatalog(SPEC, checkConfigKeys)
}

if (isMain(import.meta.url)) run()
