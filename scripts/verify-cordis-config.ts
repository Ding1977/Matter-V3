import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { isMain, report } from './lib/cli.ts'
import { collectFiles, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-cordis-config'

/** One plugin row in a Cordis config. */
export interface CordisPlugin {
  id?: unknown
  package?: unknown
  config?: unknown
}

/**
 * Workspace package names plus every JavaScript subpath they export, which
 * DSH accepts as subpath plugin specifiers.
 */
export function pluginNames(packages: Pick<PackageInfo, 'manifest'>[]): Set<string> {
  const names = new Set<string>()
  for (const { manifest } of packages) {
    if (manifest.name === undefined || manifest.name === '') continue
    names.add(manifest.name)
    if (typeof manifest.exports !== 'object' || manifest.exports === null || Array.isArray(manifest.exports)) continue
    for (const [key, value] of Object.entries(manifest.exports)) {
      if (!key.startsWith('./') || key.includes('*')) continue
      let target: unknown
      if (typeof value === 'string') target = value
      else if (value !== null && typeof value === 'object') target = (value as { default?: unknown }).default
      if (typeof target === 'string' && /\.(?:m?js|cjs)$/u.test(target)) names.add(`${manifest.name}/${key.slice(2)}`)
    }
  }
  return names
}

/** Validate a Cordis config's plugin rows against the workspace packages. */
export function checkCordisConfig(plugins: CordisPlugin[], names: Set<string>): string[] {
  const errors: string[] = []
  if (plugins.length === 0) errors.push('cordis config must declare at least one plugin')
  const ids = new Set<string>()
  for (const plugin of plugins) {
    const id = typeof plugin.id === 'string' ? plugin.id : ''
    const name = typeof plugin.package === 'string' ? plugin.package : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) errors.push(`plugin id ${JSON.stringify(plugin.id)} must be kebab-case`)
    if (ids.has(id)) errors.push(`duplicate plugin id ${id}`)
    ids.add(id)
    if (name === '') errors.push(`plugin ${id}: package must be a non-empty string`)
    else if (!names.has(name)) errors.push(`plugin ${id}: package ${name} is not in the workspace`)
    if (plugin.config !== undefined && (plugin.config === null || typeof plugin.config !== 'object' || Array.isArray(plugin.config))) {
      errors.push(`plugin ${id}: config must be an object`)
    }
  }
  return errors
}

function configFiles(pkg: PackageInfo): string[] {
  return collectFiles(
    pkg.dir,
    (_, entry) => entry === 'cordis.yml' || entry === 'cordis.patch.yml',
    entry => entry === 'node_modules',
  )
}

/** Normalize either the legacy `{ plugins: [...] }` config or a DSH bundle patch array. */
export function normalizeRows(parsed: unknown): CordisPlugin[] | undefined {
  if (Array.isArray(parsed)) {
    const rows: CordisPlugin[] = []
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      const source = 'insert' in record && Array.isArray(record.insert) ? record.insert : [record]
      for (const row of source) {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) continue
        const item = row as Record<string, unknown>
        rows.push({
          id: item.id,
          package: typeof item.package === 'string' ? item.package : item.name,
          config: item.config,
        })
      }
    }
    return rows
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const plugins = (parsed as { plugins?: unknown }).plugins
    return Array.isArray(plugins) ? plugins as CordisPlugin[] : undefined
  }
  return undefined
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(configFiles)
  if (files.length === 0) {
    console.error(`${GATE}: no cordis config files found; Cordis config lane skipped`)
    process.exit(2)
  }
  const names = pluginNames(packages)
  const violations: string[] = []
  for (const file of files) {
    const rows = normalizeRows(parse(readFileSync(file, 'utf8')))
    if (rows === undefined) {
      violations.push(`${file}: plugins must be an array`)
      continue
    }
    for (const error of checkCordisConfig(rows, names)) violations.push(`${file}: ${error}`)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
