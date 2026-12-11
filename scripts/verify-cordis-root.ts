import { readFileSync } from 'node:fs'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles } from './lib/packages.ts'

const GATE = 'verify-cordis-root'

/** Find direct Cordis root reads in one source text. */
export function findCordisRootReads(text: string): string[] {
  return [...text.matchAll(/\b(?:ctx|context)\.root\b/g)].map(match => match[0])
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(pkg => sourceFiles(pkg))
  if (packages.length === 0 || files.length === 0) {
    console.error(`${GATE}: no package sources found; Cordis root lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const file of files) {
    for (const read of findCordisRootReads(readFileSync(file, 'utf8'))) {
      violations.push(`${file}: ${read}; use the scoped context instead`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
