import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-cordis-surface'
const SOURCE = 'cordis-surface.json'
const OUTPUT = 'cordis-surface.md'
const KINDS = new Set(['service', 'slot', 'event', 'config'])

/** One Cordis surface entry. */
export interface CordisSurfaceEntry {
  name?: unknown
  kind?: unknown
  description?: unknown
}

/** Cordis surface catalog source. */
export interface CordisSurface {
  package?: unknown
  surfaces?: CordisSurfaceEntry[]
}

/** Validate the Cordis surface catalog source. */
export function checkCordisSurface(source: CordisSurface): string[] {
  const errors: string[] = []
  if (typeof source.package !== 'string' || !/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(source.package)) {
    errors.push('package must be scoped')
  }
  if (!Array.isArray(source.surfaces) || source.surfaces.length === 0) {
    errors.push('surfaces must be a non-empty array')
    return errors
  }
  const names = new Set<string>()
  for (const surface of source.surfaces) {
    const name = typeof surface.name === 'string' ? surface.name : ''
    if (!/^ctx(?:\.[a-z][A-Za-z0-9]*)+$/.test(name)) errors.push(`surface ${JSON.stringify(surface.name)} must start with ctx.`)
    if (names.has(name)) errors.push(`duplicate surface ${name}`)
    names.add(name)
    if (typeof surface.kind !== 'string' || !KINDS.has(surface.kind)) {
      errors.push(`surface ${name}: kind must be one of ${[...KINDS].join(', ')}`)
    }
    if (typeof surface.description !== 'string' || surface.description.trim() === '') {
      errors.push(`surface ${name || '(unknown)'}: description must be non-empty`)
    }
  }
  return errors
}

/** Render the Cordis surface catalog. */
export function renderCordisSurface(source: CordisSurface): string {
  const rows = (source.surfaces ?? []).map(surface =>
    `| \`${String(surface.name ?? '')}\` | ${String(surface.kind ?? '')} | ${String(surface.description ?? '')} |`)
  return ['# Cordis surface', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Surface | Kind | Description |', '|---|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'Cordis surface',
    source: SOURCE,
    output: OUTPUT,
    check: checkCordisSurface,
    render: renderCordisSurface,
  })
}

if (isMain(import.meta.url)) run()
