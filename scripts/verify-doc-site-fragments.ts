import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { catalogSourceRoot } from './lib/catalog-specs.ts'

const GATE = 'verify-doc-site-fragments'
const SOURCE = 'doc-site.json'

/** One documentation site manifest. */
export interface DocSite {
  pages?: Record<string, string[]>
  links?: { from?: unknown; to?: unknown }[]
}

/** Validate page fragments and cross-page fragment links. */
export function checkDocSite(site: DocSite): string[] {
  const errors: string[] = []
  const pages = site.pages ?? {}
  if (Object.keys(pages).length === 0) errors.push('site must declare at least one page')
  for (const [path, fragments] of Object.entries(pages)) {
    if (!path.startsWith('/')) errors.push(`page ${JSON.stringify(path)} must start with "/"`)
    if (!Array.isArray(fragments)) {
      errors.push(`page ${path}: fragments must be an array`)
      continue
    }
    if (new Set(fragments).size !== fragments.length) errors.push(`page ${path}: duplicate fragment`)
    for (const fragment of fragments) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fragment)) errors.push(`page ${path}: invalid fragment ${JSON.stringify(fragment)}`)
    }
  }
  for (const link of site.links ?? []) {
    const from = typeof link.from === 'string' ? link.from : ''
    const to = typeof link.to === 'string' ? link.to : ''
    if (!(from in pages)) errors.push(`link source ${JSON.stringify(from)} is not a declared page`)
    if (/^[a-z][a-z0-9+.-]*:/i.test(to)) continue
    const [path, fragment] = to.split('#')
    if (!(path in pages)) {
      errors.push(`link target ${JSON.stringify(path)} is not a declared page`)
      continue
    }
    if (fragment !== undefined && !pages[path].includes(fragment)) {
      errors.push(`link target ${to}: fragment ${JSON.stringify(fragment)} is not declared`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const sourceRoot = catalogSourceRoot()
  if (sourceRoot === null) {
    console.error(`${GATE}: ${process.env.CATALOG_SOURCE_ROOT ?? 'runtime/catalogs'}/ absent; doc-site lane skipped`)
    process.exit(2)
  }
  const path = join(sourceRoot.abs, SOURCE)
  if (!existsSync(path)) {
    console.error(`${GATE}: missing ${sourceRoot.rel}/${SOURCE}; doc-site lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkDocSite(JSON.parse(readFileSync(path, 'utf8')) as DocSite))
}

if (isMain(import.meta.url)) run()
