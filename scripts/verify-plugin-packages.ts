import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-plugin-packages'
const SOURCE = 'plugin-packages.json'
const OUTPUT = 'plugin-packages.md'
const KINDS = new Set(['plugin', 'client', 'bundle', 'library'])

/** One plugin package entry. */
export interface PluginPackage {
  name?: unknown
  kind?: unknown
  entry?: unknown
}

/** Plugin package list source. */
export interface PluginPackages {
  packages?: PluginPackage[]
}

/** Validate the plugin package list. */
export function checkPluginPackages(source: PluginPackages): string[] {
  const errors: string[] = []
  if (!Array.isArray(source.packages) || source.packages.length === 0) {
    errors.push('packages must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const pkg of source.packages) {
    const name = typeof pkg.name === 'string' ? pkg.name : ''
    if (!/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(name)) errors.push(`package ${JSON.stringify(pkg.name)} must be scoped`)
    if (names.has(name)) errors.push(`duplicate package ${name}`)
    names.add(name)
    if (typeof pkg.kind !== 'string' || !KINDS.has(pkg.kind)) {
      errors.push(`package ${name}: kind must be one of ${[...KINDS].join(', ')}`)
    }
    const entry = typeof pkg.entry === 'string' ? pkg.entry : ''
    if (!entry.startsWith('src/') || entry.includes('..')) {
      errors.push(`package ${name}: entry must be a src/ path`)
    }
  }
  return errors
}

/** Render the plugin package list. */
export function renderPluginPackages(source: PluginPackages): string {
  const rows = (source.packages ?? []).map(pkg =>
    `| \`${String(pkg.name ?? '')}\` | ${String(pkg.kind ?? '')} | \`${String(pkg.entry ?? '')}\` |`)
  return ['# Plugin packages', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Package | Kind | Entry |', '|---|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'plugin package',
    source: SOURCE,
    output: OUTPUT,
    check: checkPluginPackages,
    render: renderPluginPackages,
  })
}

if (isMain(import.meta.url)) run()
