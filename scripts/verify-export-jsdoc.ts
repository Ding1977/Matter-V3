import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { lineOf, parseTypeScript } from './lib/ast.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-export-jsdoc'
const PATTERNS = ['scripts/**/*.ts']

function hasExportModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

/** Find exported declarations without a JSDoc description. */
export function findMissingJsdoc(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const violations: string[] = []
  for (const statement of source.statements) {
    if (!hasExportModifier(statement)) continue
    if (ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) continue
    const docs = ts.getJSDocCommentsAndTags(statement)
    const described = docs.some(doc => ts.isJSDoc(doc) && (doc.comment ?? '').toString().trim() !== '')
    if (!described) violations.push(`${file}:${lineOf(source, statement)}: exported declaration needs JSDoc`)
  }
  return violations
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS).filter(file => !file.endsWith('.d.ts') && !file.endsWith('.spec.ts') && !file.includes('/__fixtures__/'))
  if (files.length === 0) {
    console.error(`${GATE}: no TypeScript files found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => findMissingJsdoc(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
