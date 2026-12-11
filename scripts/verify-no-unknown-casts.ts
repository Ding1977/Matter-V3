import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-no-unknown-casts'
const PATTERNS = ['scripts/**/*.ts']

/** Find `as unknown` and `<unknown>` casts. */
export function findUnknownCasts(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const violations: string[] = []
  walk(source, node => {
    if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
      && node.type.kind === ts.SyntaxKind.UnknownKeyword) {
      violations.push(`${file}:${lineOf(source, node)}: cast to unknown`)
    }
  })
  return violations
}

/** Run the gate. */
export function run(): never {
  return runAstGate(GATE, PATTERNS, findUnknownCasts)
}

if (isMain(import.meta.url)) run()
