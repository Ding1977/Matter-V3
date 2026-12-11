import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-cordis-inspect-catalog'
const SOURCE = 'cordis-inspect.json'
const OUTPUT = 'cordis-inspect-catalog.md'

/** One Cordis inspection entry. */
export interface InspectEntry {
  name?: unknown
  description?: unknown
}

/** Cordis inspection catalog source. */
export interface InspectCatalog {
  inspections?: InspectEntry[]
}

/** Validate the Cordis inspection catalog source. */
export function checkInspectCatalog(catalog: InspectCatalog): string[] {
  const errors: string[] = []
  if (!Array.isArray(catalog.inspections) || catalog.inspections.length === 0) {
    errors.push('inspections must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const entry of catalog.inspections) {
    const name = typeof entry.name === 'string' ? entry.name : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) errors.push(`inspection ${JSON.stringify(entry.name)} must be kebab-case`)
    if (names.has(name)) errors.push(`duplicate inspection ${name}`)
    names.add(name)
    if (typeof entry.description !== 'string' || entry.description.trim() === '') {
      errors.push(`inspection ${name || '(unknown)'}: description must be non-empty`)
    }
  }
  return errors
}

/** Render the inspection catalog. */
export function renderInspectCatalog(catalog: InspectCatalog): string {
  const rows = (catalog.inspections ?? []).map(entry =>
    `| \`${String(entry.name ?? '')}\` | ${String(entry.description ?? '')} |`)
  return ['# Cordis inspect catalog', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Inspection | Description |', '|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'inspect catalog',
    source: SOURCE,
    output: OUTPUT,
    check: checkInspectCatalog,
    render: renderInspectCatalog,
  })
}

if (isMain(import.meta.url)) run()
