import { isMain } from './lib/cli.ts'
import { runRenderedCatalog } from './lib/catalog-specs.ts'
import { renderDependencyCatalog } from './lib/catalogs.ts'
import { loadCorpus } from './lib/package-gates.ts'

const GATE = 'verify-dependency-catalog'

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  return runRenderedCatalog(GATE, 'dependency-catalog.md', packages, renderDependencyCatalog)
}

if (isMain(import.meta.url)) run()
