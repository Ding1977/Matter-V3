import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-compiler-parity'
const LEFT = 'left.txt'
const RIGHT = 'right.txt'

/** Compare two compiler outputs line by line. */
export function compareCompilerOutputs(left: string, right: string): string[] {
  const normalize = (text: string): string[] => text.replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n')
  const leftLines = normalize(left)
  const rightLines = normalize(right)
  if (leftLines.length !== rightLines.length) {
    return [`line count differs: ${leftLines.length} vs ${rightLines.length}`]
  }
  const errors: string[] = []
  for (let index = 0; index < leftLines.length; index += 1) {
    if (leftLines[index] !== rightLines[index]) {
      errors.push(`line ${index + 1} differs: ${JSON.stringify(leftLines[index])} vs ${JSON.stringify(rightLines[index])}`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.COMPILER_PARITY_ROOT ?? 'scripts/__fixtures__/compiler-parity'
  const base = join(root, rel)
  const leftPath = join(base, LEFT)
  const rightPath = join(base, RIGHT)
  if (!existsSync(leftPath) || !existsSync(rightPath)) {
    console.error(`${GATE}: ${rel}/{${LEFT},${RIGHT}} absent; compiler parity lane skipped`)
    process.exit(2)
  }
  return report(GATE, compareCompilerOutputs(readFileSync(leftPath, 'utf8'), readFileSync(rightPath, 'utf8')))
}

if (isMain(import.meta.url)) run()
