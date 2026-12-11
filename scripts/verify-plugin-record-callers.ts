import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { parseTypeScript } from './lib/ast.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles } from './lib/packages.ts'

const GATE = 'verify-plugin-record-callers'

/** Find `ctx.plugin()` calls whose first argument is not a plugin record. */
export function findPluginRecordViolations(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'plugin') {
      const first = node.arguments[0]
      if (first === undefined) errors.push(`${file}: ctx.plugin() needs a plugin record`)
      else if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
        errors.push(`${file}: ctx.plugin() must receive a plugin record, not a string`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const plugins = packages.filter(pkg => pkg.manifest.dsh?.plugin === true)
  if (plugins.length === 0) {
    console.error(`${GATE}: no dsh.plugin packages found; plugin record lane skipped`)
    process.exit(2)
  }
  const violations = plugins.flatMap(pkg =>
    sourceFiles(pkg).flatMap(file => findPluginRecordViolations(file, readFileSync(file, 'utf8'))))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
