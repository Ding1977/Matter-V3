import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-official-bundle-catalog'
const SOURCE = 'official-bundles.json'
const OUTPUT = 'official-bundles.md'

/** One official bundle entry. */
export interface OfficialBundle {
  name?: unknown
  packages?: unknown
}

/** Official bundle catalog source. */
export interface OfficialBundles {
  bundles?: OfficialBundle[]
}

/** Validate official bundle names and package lists. */
export function checkOfficialBundles(source: OfficialBundles): string[] {
  const errors: string[] = []
  if (!Array.isArray(source.bundles) || source.bundles.length === 0) {
    errors.push('bundles must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const bundle of source.bundles) {
    const name = typeof bundle.name === 'string' ? bundle.name : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) errors.push(`bundle ${JSON.stringify(bundle.name)} must be kebab-case`)
    if (names.has(name)) errors.push(`duplicate bundle ${name}`)
    names.add(name)
    if (!Array.isArray(bundle.packages) || bundle.packages.length === 0) {
      errors.push(`bundle ${name}: packages must be a non-empty array`)
      continue
    }
    const packages = new Set<string>()
    for (const pkg of bundle.packages) {
      if (typeof pkg !== 'string' || !/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(pkg)) {
        errors.push(`bundle ${name}: package ${JSON.stringify(pkg)} must be scoped`)
        continue
      }
      if (packages.has(pkg)) errors.push(`bundle ${name}: duplicate package ${pkg}`)
      packages.add(pkg)
    }
  }
  return errors
}

/** Render the official bundle catalog. */
export function renderOfficialBundles(source: OfficialBundles): string {
  const rows = (source.bundles ?? []).map(bundle => {
    const packages = Array.isArray(bundle.packages) ? bundle.packages as string[] : []
    return `| \`${String(bundle.name ?? '')}\` | ${packages.map(pkg => `\`${pkg}\``).join(', ')} |`
  })
  return ['# Official bundles', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Bundle | Packages |', '|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'official bundle',
    source: SOURCE,
    output: OUTPUT,
    check: checkOfficialBundles,
    render: renderOfficialBundles,
  })
}

if (isMain(import.meta.url)) run()
