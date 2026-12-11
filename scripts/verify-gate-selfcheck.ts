import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-gate-selfcheck'

/** Return verifier implementations that have no sibling spec. */
export function missingSpecs(implementations: string[]): string[] {
  return implementations.filter(file => !existsSync(join(root, file.replace(/\.ts$/, '.spec.ts'))))
}

/** Run the gate. */
export function run(): never {
  const implementations = uniqueRepoFiles(['scripts/verify-*.ts'])
    .filter(file => !file.endsWith('.spec.ts'))
  if (implementations.length === 0) {
    console.error(`${GATE}: no verifier implementations found`)
    process.exit(1)
  }
  const violations = missingSpecs(implementations).map(file => `${file}: missing ${file.replace(/\.ts$/, '.spec.ts')}`)
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
