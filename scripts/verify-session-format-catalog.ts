import { isMain } from './lib/cli.ts'
import { checkUniqueNames, runCatalog, type CatalogSpec } from './lib/catalog-specs.ts'

/** Session format catalog specification. */
export const SPEC: CatalogSpec = {
  gate: 'verify-session-format-catalog',
  title: 'Session format catalog',
  source: 'session-format-catalog.json',
  output: 'session-format-catalog.md',
  itemsKey: 'fields',
  columns: [
    { header: 'Field', value: row => `\`${String(row.name ?? '')}\`` },
    { header: 'Type', value: row => `\`${String(row.type ?? '')}\`` },
    { header: 'Required', value: row => (row.required === true ? 'yes' : 'no') },
  ],
}

const TYPES = new Set(['string', 'number', 'boolean', 'object', 'array', 'null'])

/** Validate session field names, types, required flags, and uniqueness. */
export function checkSessionFields(rows: Record<string, unknown>[]): string[] {
  const errors = checkUniqueNames(rows, { label: 'field', pattern: /^[a-z][A-Za-z0-9]*$/, hint: 'camelCase' })
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (typeof row.type !== 'string' || !TYPES.has(row.type)) errors.push(`field ${name}: type must be one of ${[...TYPES].join(', ')}`)
    if (typeof row.required !== 'boolean') errors.push(`field ${name}: required must be a boolean`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  return runCatalog(SPEC, checkSessionFields)
}

if (isMain(import.meta.url)) run()
