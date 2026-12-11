import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { parseTypeScript } from './lib/ast.ts'
import { loadCorpus } from './lib/package-gates.ts'

const GATE = 'verify-plugin-entry-exports'
const ENTRY = 'src/index.ts'

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

/** Validate a plugin entry's apply/default exports. */
export function checkPluginExports(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []
  let apply: ts.Node | null = null
  let defaultExport = false
  let nameText: string | null = null

  const visit = (node: ts.Node): void => {
    if (ts.isExportAssignment(node) && !node.isExportEquals) defaultExport = true
    if ((ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) && hasExportModifier(node)) {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'apply') apply = node
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === 'apply') apply = node
          if (ts.isIdentifier(declaration.name) && declaration.name.text === 'name') nameText = declaration.getText(source)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)

  if (apply === null && !defaultExport) errors.push(`${file}: plugin must export "apply" or a default service`)
  if (apply !== null && defaultExport) errors.push(`${file}: "apply" plugin must not also default-export`)
  if (nameText !== null) {
    if (!/=\s*(['"`])[^'"`]+\1/.test(nameText)) errors.push(`${file}: exported "name" must be a string literal`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const plugins = packages.filter(pkg => pkg.manifest.dsh?.plugin === true)
  if (plugins.length === 0) {
    console.error(`${GATE}: no dsh.plugin packages found; plugin entry lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const pkg of plugins) {
    const entry = join(pkg.dir, ENTRY)
    if (!existsSync(entry)) {
      violations.push(`${pkg.rel}: missing ${ENTRY}`)
      continue
    }
    violations.push(...checkPluginExports(`${pkg.rel}/${ENTRY}`, readFileSync(entry, 'utf8')))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
