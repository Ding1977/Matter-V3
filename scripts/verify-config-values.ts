import { isMain } from './lib/cli.ts'
import { runCatalogArtifact } from './lib/catalog-specs.ts'

const GATE = 'verify-config-values'
const SOURCE = 'config-values.json'
const OUTPUT = 'config-values.md'

/** One enum config key. */
export interface ConfigValueEntry {
  key?: unknown
  type?: unknown
  values?: unknown
}

/** Config values source. */
export interface ConfigValues {
  keys?: ConfigValueEntry[]
}

/** Validate enum keys and their allowed values. */
export function checkConfigValues(source: ConfigValues): string[] {
  const errors: string[] = []
  if (!Array.isArray(source.keys) || source.keys.length === 0) {
    errors.push('keys must be a non-empty array')
    return errors
  }
  const keys = new Set<string>()
  for (const entry of source.keys) {
    const key = typeof entry.key === 'string' ? entry.key : ''
    if (!/^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)*$/.test(key)) errors.push(`key ${JSON.stringify(entry.key)} must be dotted camelCase`)
    if (keys.has(key)) errors.push(`duplicate key ${key}`)
    keys.add(key)
    if (entry.type !== 'enum') {
      if (entry.values !== undefined) errors.push(`key ${key}: values only apply to enum keys`)
      continue
    }
    if (!Array.isArray(entry.values) || entry.values.length === 0) {
      errors.push(`key ${key}: enum values must be a non-empty array`)
      continue
    }
    const values = new Set<string>()
    for (const value of entry.values) {
      if (typeof value !== 'string' || value.trim() === '') {
        errors.push(`key ${key}: value ${JSON.stringify(value)} must be a non-empty string`)
        continue
      }
      if (values.has(value)) errors.push(`key ${key}: duplicate value ${value}`)
      values.add(value)
    }
  }
  return errors
}

/** Render the config values catalog. */
export function renderConfigValues(source: ConfigValues): string {
  const rows = (source.keys ?? []).map(entry => {
    const values = Array.isArray(entry.values) ? entry.values as string[] : []
    return `| \`${String(entry.key ?? '')}\` | ${values.join(', ')} |`
  })
  return ['# Config values', '', `> Generated from ${SOURCE}; do not edit.`, '', '| Key | Values |', '|---|---|', ...rows, ''].join('\n')
}

/** Run the gate. */
export function run(): never {
  return runCatalogArtifact({
    gate: GATE,
    lane: 'config values',
    source: SOURCE,
    output: OUTPUT,
    check: checkConfigValues,
    render: renderConfigValues,
  })
}

if (isMain(import.meta.url)) run()
