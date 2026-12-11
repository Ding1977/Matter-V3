import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-no-nested-ternary'
const PATTERNS = ['scripts/**/*.ts']

/** Find conditional expressions nested directly in another conditional's branches. */
export function findNestedTernaries(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const violations: string[] = []
  walk(source, node => {
    if (!ts.isConditionalExpression(node)) return
    const parent = node.parent
    if (parent !== undefined && ts.isConditionalExpression(parent)
      && (parent.whenTrue === node || parent.whenFalse === node)) {
      violations.push(`${file}:${lineOf(source, node)}: nested ternary; use an explicit branch or helper`)
    }
  })
  return violations
}

/** Run the gate. */
export function run(): never {
  return runAstGate(GATE, PATTERNS, findNestedTernaries)
}

if (isMain(import.meta.url)) run()
