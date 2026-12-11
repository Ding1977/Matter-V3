import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { parseTypeScript } from './lib/ast.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles } from './lib/packages.ts'

const GATE = 'verify-no-bare-dispatcher'

/** Find calls that invoke a bare `dispatch(...)` instead of a proxy-aware receiver. */
export function findBareDispatches(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'dispatch') {
      errors.push(`${file}: bare dispatch(); call a proxy-aware receiver such as ctx.dispatch()`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(pkg => sourceFiles(pkg))
  if (files.length === 0) {
    console.error(`${GATE}: no package sources found; bare dispatcher lane skipped`)
    process.exit(2)
  }
  return report(GATE, files.flatMap(file => findBareDispatches(file, readFileSync(file, 'utf8'))))
}

if (isMain(import.meta.url)) run()
