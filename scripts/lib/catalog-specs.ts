import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeOrCompare } from './artifacts.ts'
import { report } from './cli.ts'
import { root } from './repo-files.ts'

/** One column of a generated catalog. */
export interface CatalogColumn {
  header: string
  value: (row: Record<string, unknown>) => string
}

/** One generated catalog's source, output, and columns. */
export interface CatalogSpec {
  gate: string
  title: string
  source: string
  output: string
  itemsKey: string
  columns: CatalogColumn[]
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** Render one catalog table from source rows. */
export function renderCatalog(spec: CatalogSpec, rows: Record<string, unknown>[]): string {
  const header = `| ${spec.columns.map(column => column.header).join(' | ')} |`
  const divider = `|${spec.columns.map(() => '---').join('|')}|`
  const body = rows.map(row => `| ${spec.columns.map(column => cell(column.value(row))).join(' | ')} |`)
  return [
    `# ${spec.title}`,
    '',
    `> Generated from ${spec.source}; do not edit.`,
    '',
    header,
    divider,
    ...body,
    '',
  ].join('\n')
}

/** Resolve the source root configured for catalog generation. */
export function catalogSourceRoot(): { abs: string; rel: string } | null {
  const rel = process.env.CATALOG_SOURCE_ROOT ?? 'runtime/catalogs'
  const abs = join(root, rel)
  return existsSync(abs) ? { abs, rel } : null
}

/** One generated artifact whose rows are validated and rendered by the gate. */
export interface ArtifactSpec<T> {
  gate: string
  /** Lane name used in skip and violation messages. */
  lane: string
  source: string
  output: string
  check: (value: T) => string[]
  render: (value: T) => string
}

/** Run one generated-artifact gate with validation and `--write`. */
export function runCatalogArtifact<T>(spec: ArtifactSpec<T>): never {
  const sourceRoot = catalogSourceRoot()
  if (sourceRoot === null) {
    console.error(`${spec.gate}: ${process.env.CATALOG_SOURCE_ROOT ?? 'runtime/catalogs'}/ absent; ${spec.lane} lane skipped`)
    process.exit(2)
  }
  const sourcePath = join(sourceRoot.abs, spec.source)
  if (!existsSync(sourcePath)) {
    console.error(`${spec.gate}: missing ${sourceRoot.rel}/${spec.source}; ${spec.lane} lane skipped`)
    process.exit(2)
  }
  const value = JSON.parse(readFileSync(sourcePath, 'utf8')) as T
  const errors = spec.check(value)
  if (errors.length > 0) return report(spec.gate, errors)
  const expected = spec.render(value)
  return writeOrCompare(spec.gate, join(process.env.CATALOG_ROOT ?? 'docs', spec.output), expected)
}

/** Render one catalog from an already-loaded corpus and compare or write it. */
export function runRenderedCatalog<T>(gate: string, output: string, value: T, render: (value: T) => string): never {
  return writeOrCompare(gate, join(process.env.CATALOG_ROOT ?? 'docs', output), render(value))
}

/** Run one generated-catalog gate with check-by-default and `--write`. */
export function runCatalog(spec: CatalogSpec, validate?: (rows: Record<string, unknown>[]) => string[]): never {
  return runCatalogArtifact<Record<string, unknown>>({
    gate: spec.gate,
    lane: 'catalog',
    source: spec.source,
    output: spec.output,
    check: value => {
      const items = value[spec.itemsKey]
      if (!Array.isArray(items)) return [`${spec.source} must contain a ${JSON.stringify(spec.itemsKey)} array`]
      return validate?.(items as Record<string, unknown>[]) ?? []
    },
    render: value => renderCatalog(spec, (value[spec.itemsKey] as Record<string, unknown>[]) ?? []),
  })
}

/** One row-name rule for {@link checkUniqueNames}. */
export interface NameRule {
  /** Row label, e.g. `tool`. */
  label: string
  pattern: RegExp
  /** Human-readable pattern description used in violations. */
  hint: string
}

/** Validate that every row has a well-formed, unique `name`. */
export function checkUniqueNames(rows: Record<string, unknown>[], rule: NameRule): string[] {
  const errors: string[] = []
  const names = new Set<string>()
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (!rule.pattern.test(name)) errors.push(`${rule.label} ${JSON.stringify(row.name)} must be ${rule.hint}`)
    if (names.has(name)) errors.push(`duplicate ${rule.label} ${name}`)
    names.add(name)
  }
  return errors
}
