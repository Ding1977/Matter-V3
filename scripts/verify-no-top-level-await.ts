import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { isInsideFunction, lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-no-top-level-await'
const PATTERNS = ['scripts/**/*.ts']

/** Find await expressions outside any function. */
export function findTopLevelAwaits(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const violations: string[] = []
  walk(source, node => {
    if (ts.isAwaitExpression(node) && !isInsideFunction(node)) {
      violations.push(`${file}:${lineOf(source, node)}: module-scope await; wrap in an async function`)
    }
  })
  return violations
}

/** Run the gate. */
export function run(): never {
  return runAstGate(GATE, PATTERNS, findTopLevelAwaits)
}

if (isMain(import.meta.url)) run()
