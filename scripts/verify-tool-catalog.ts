import { isMain } from './lib/cli.ts'
import { checkUniqueNames, runCatalog, type CatalogSpec } from './lib/catalog-specs.ts'

/** Tool catalog specification. */
export const SPEC: CatalogSpec = {
  gate: 'verify-tool-catalog',
  title: 'Tool catalog',
  source: 'tool-catalog.json',
  output: 'tool-catalog.md',
  itemsKey: 'tools',
  columns: [
    { header: 'Tool', value: row => `\`${String(row.name ?? '')}\`` },
    { header: 'Description', value: row => String(row.description ?? '') },
  ],
}

/** Validate tool names, descriptions, parameter schemas, and uniqueness. */
export function checkTools(rows: Record<string, unknown>[]): string[] {
  const errors = checkUniqueNames(rows, { label: 'tool', pattern: /^[a-z][A-Za-z0-9_]*$/, hint: 'camelCase or snake_case' })
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (typeof row.description !== 'string' || row.description.trim() === '') {
      errors.push(`tool ${name || '(unknown)'}: description must be non-empty`)
    }
    const params = row.parameters
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      errors.push(`tool ${name || '(unknown)'}: parameters must be an object schema`)
      continue
    }
    const schema = params as { type?: unknown; properties?: unknown; required?: unknown }
    if (schema.type !== 'object') errors.push(`tool ${name}: parameters.type must be "object"`)
    if (schema.properties === null || typeof schema.properties !== 'object' || Array.isArray(schema.properties)
      || Object.keys(schema.properties).length === 0) {
      errors.push(`tool ${name}: parameters.properties must be a non-empty object`)
    }
    if (schema.required !== undefined) {
      if (!Array.isArray(schema.required)) {
        errors.push(`tool ${name}: parameters.required must be an array`)
      } else {
        const properties = schema.properties !== null && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
          ? Object.keys(schema.properties)
          : []
        for (const field of schema.required) {
          if (typeof field !== 'string' || !properties.includes(field)) {
            errors.push(`tool ${name}: required field ${JSON.stringify(field)} is not a declared property`)
          }
        }
      }
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  return runCatalog(SPEC, checkTools)
}

if (isMain(import.meta.url)) run()
