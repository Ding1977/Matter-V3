import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { runVitestLane } from './lib/vitest.ts'
import { gatesForMode, type Gate } from './run-gates.ts'

const GATE = 'verify-doc-standard-tests'

/** Doc-standard rules whose self-tests this gate runs. */
const DOC_RULE_GATES = new Set([
  'markdown-wrap',
  'markdown-links',
  'doc-budgets',
  'doc-refs',
  'concrete-terms',
  'doc-reachability',
  'subsystem-pages',
  'agent-note-format',
  'translation-pairing',
  'type-equiv',
])

/** The self-test path that belongs to one doc-standard gate. */
export function specPathFor(gate: Gate): string | null {
  const script = gate.command.find(part => part.startsWith('scripts/') && part.endsWith('.ts'))
  if (script === undefined) return null
  return script.replace(/\.ts$/, '.spec.ts')
}

/** Self-test paths for the doc-standard rules in one aggregate. */
export function docStandardSpecs(gates: Gate[]): string[] {
  const specs = new Set<string>()
  for (const gate of gates) {
    if (!DOC_RULE_GATES.has(gate.id)) continue
    const spec = specPathFor(gate)
    if (spec !== null) specs.add(spec)
  }
  return [...specs].sort()
}

/** Run the gate. */
export function run(): never {
  const specs = docStandardSpecs(gatesForMode('doc-sync'))
  if (specs.length === 0) {
    console.error(`${GATE}: no doc-standard rule specs; doc-standard lane skipped`)
    process.exit(2)
  }
  const missing = specs.filter(spec => !existsSync(join(root, spec)))
  if (missing.length > 0) return report(GATE, missing.map(spec => `${spec}: doc-standard rule has no self-test`))
  return runVitestLane({ gate: GATE, lane: 'doc-standard', files: specs })
}

if (isMain(import.meta.url)) run()
