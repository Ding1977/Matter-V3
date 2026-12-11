import { isMain } from './lib/cli.ts'
import { runRenderedCatalog } from './lib/catalog-specs.ts'
import { renderModuleGraph } from './lib/catalogs.ts'
import { loadCorpus } from './lib/package-gates.ts'

const GATE = 'verify-module-graph'

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  return runRenderedCatalog(GATE, 'module-graph.md', packages, renderModuleGraph)
}

if (isMain(import.meta.url)) run()
