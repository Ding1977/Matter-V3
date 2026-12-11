import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { importSpecifiers, sourceFiles, type PackageInfo } from './lib/packages.ts'

const GATE = 'verify-client-domain-graph'
const LAYERS = ['contract', 'domain', 'apply'] as const

/** One client layer. */
export type ClientLayer = typeof LAYERS[number]

/** Resolve the client layer for a source path, if any. */
export function layerOf(path: string): ClientLayer | null {
  const normalized = path.replace(/\\/g, '/')
  for (const layer of LAYERS) {
    if (normalized.includes(`/src/client/${layer}/`)) return layer
  }
  return null
}

const ALLOWED: Record<ClientLayer, ClientLayer[]> = {
  contract: ['contract'],
  domain: ['contract', 'domain'],
  apply: ['contract', 'domain', 'apply'],
}

/** Enforce contract -> domain -> apply import direction. */
export function checkClientDomainGraph(files: { path: string; text: string }[]): string[] {
  const errors: string[] = []
  for (const file of files) {
    const from = layerOf(file.path)
    if (from === null) continue
    for (const specifier of importSpecifiers(file.text)) {
      if (!specifier.startsWith('.')) continue
      const target = resolve(dirname(file.path), specifier)
      const to = layerOf(target)
      if (to === null) continue
      if (!ALLOWED[from].includes(to)) {
        errors.push(`${file.path}: ${from} must not import ${to} (${specifier})`)
      }
    }
  }
  return errors
}

/** Require all three layers when a package has any client layer. */
export function checkClientLayers(packages: PackageInfo[], files: { path: string }[]): string[] {
  const errors: string[] = []
  for (const pkg of packages) {
    const layers = new Set(files.filter(file => file.path.startsWith(`${pkg.dir.replace(/\\/g, '/')}/`))
      .map(file => layerOf(file.path)).filter((layer): layer is ClientLayer => layer !== null))
    if (layers.size === 0) continue
    for (const layer of LAYERS) {
      if (!layers.has(layer)) errors.push(`${pkg.rel}: client package is missing the ${layer} layer`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(pkg =>
    sourceFiles(pkg).map(path => ({ path, text: readFileSync(path, 'utf8') })))
  const clientFiles = files.filter(file => layerOf(file.path) !== null)
  if (clientFiles.length === 0) {
    console.error(`${GATE}: no src/client layers found; client domain graph lane skipped`)
    process.exit(2)
  }
  return report(GATE, [
    ...checkClientLayers(packages, clientFiles),
    ...checkClientDomainGraph(clientFiles),
  ])
}


if (isMain(import.meta.url)) run()
