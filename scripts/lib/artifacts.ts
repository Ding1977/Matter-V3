import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { compareCatalog } from './catalogs.ts'
import { report } from './cli.ts'
import { root } from './repo-files.ts'

/** Write a generated artifact under `--write`, otherwise compare it to the committed copy. */
export function writeOrCompare(gate: string, file: string, expected: string): never {
  if (process.argv.includes('--write')) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), expected)
    report(gate, [])
  }
  const actual = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null
  return report(gate, compareCatalog(file, expected, actual))
}
