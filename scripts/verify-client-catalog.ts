import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-client-catalog'
const SOURCE = 'client-catalog.json'
const OUTPUT = 'client-catalog.md'

/** One client component entry. */
export interface ClientComponent {
  name?: unknown
  module?: unknown
  props?: unknown
}

/** Client catalog source. */
export interface ClientCatalog {
  components?: ClientComponent[]
}

/** Validate the client component catalog source. */
export function checkClientCatalog(catalog: ClientCatalog): string[] {
  const errors: string[] = []
  if (!Array.isArray(catalog.components) || catalog.components.length === 0) {
    errors.push('components must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const component of catalog.components) {
    const name = typeof component.name === 'string' ? component.name : ''
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) errors.push(`component ${JSON.stringify(component.name)} must be PascalCase`)
    if (names.has(name)) errors.push(`duplicate component ${name}`)
    names.add(name)
    if (typeof component.module !== 'string' || component.module.trim() === '') {
      errors.push(`component ${name || '(unknown)'}: module must be non-empty`)
    }
    if (!Array.isArray(component.props) || component.props.length === 0) {
      errors.push(`component ${name || '(unknown)'}: props must be a non-empty array`)
      continue
    }
    const props = new Set<string>()
    for (const prop of component.props) {
      if (typeof prop !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(prop)) {
        errors.push(`component ${name}: prop ${JSON.stringify(prop)} must be camelCase`)
        continue
      }
      if (props.has(prop)) errors.push(`component ${name}: duplicate prop ${prop}`)
      props.add(prop)
    }
  }
  return errors
}

/** Render the client component catalog. */
export function renderClientCatalog(catalog: ClientCatalog): string {
  const rows = (catalog.components ?? []).map(component =>
    `| \`${String(component.name ?? '')}\` | \`${String(component.module ?? '')}\` | ${(component.props as string[] | undefined ?? []).map(prop => `\`${prop}\``).join(', ')} |`)
  return ['# Client catalog', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Component | Module | Props |', '|---|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'client catalog',
    source: SOURCE,
    output: OUTPUT,
    check: checkClientCatalog,
    render: renderClientCatalog,
  })
}

if (isMain(import.meta.url)) run()
