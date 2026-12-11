import { readFileSync } from 'node:fs'
import { isMain, report } from './lib/cli.ts'
import { uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-typescript-compiler'
const WRAPPER = 'scripts/lib/tsc.ts'

/** Find direct TypeScript compiler paths outside the wrapper. */
export function findDirectCompilerPaths(file: string, text: string): string[] {
  if (file === WRAPPER) return []
  const matches = text.match(/typescript\/bin\/tsc|node_modules\/typescript/g)
  return matches === null ? [] : matches
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(['scripts/**/*.ts']).filter(file => !file.endsWith('.spec.ts'))
  if (files.length === 0) {
    console.error(`${GATE}: no scripts found; TypeScript compiler lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const file of files) {
    for (const path of findDirectCompilerPaths(file, readFileSync(file, 'utf8'))) {
      violations.push(`${file}: starts the compiler via ${path}; use scripts/lib/tsc.ts`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
