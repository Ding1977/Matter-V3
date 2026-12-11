import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-empty-catch'
const PATTERNS = ['scripts/**/*.ts']

/** Find empty catch clauses that do not name the failure and state why it is safe. */
export function findEmptyCatches(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const violations: string[] = []
  walk(source, node => {
    if (!ts.isCatchClause(node)) return
    const statements = node.block.statements.filter(statement => statement.kind !== ts.SyntaxKind.EmptyStatement)
    if (statements.length > 0) return
    const line = lineOf(source, node)
    const binding = node.variableDeclaration?.name
    if (binding === undefined || !ts.isIdentifier(binding) || !binding.text.startsWith('_') || binding.text === '_') {
      violations.push(`${file}:${line}: empty catch must bind the expected failure with a _name`)
    }
    if (!/\/\/|\/\*/.test(node.block.getText(source))) {
      violations.push(`${file}:${line}: empty catch must state why discarding the failure is safe`)
    }
  })
  return violations
}

/** Run the gate. */
export function run(): never {
  return runAstGate(GATE, PATTERNS, findEmptyCatches)
}

if (isMain(import.meta.url)) run()
