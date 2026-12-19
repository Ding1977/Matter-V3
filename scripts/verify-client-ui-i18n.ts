import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles } from './lib/packages.ts'

const GATE = 'verify-client-ui-i18n'
const LITERAL_ATTRIBUTES = new Set(['title', 'placeholder', 'aria-label', 'alt'])

function visible(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value)
}

/** Find user-visible literals in one client source file. */
export function checkClientUiText(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const errors: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) && visible(node.text.trim())) {
      errors.push(`${file}: hardcoded JSX text ${JSON.stringify(node.text.trim())}`)
    }
    if (ts.isJsxAttribute(node)
      && LITERAL_ATTRIBUTES.has(node.name.getText(source))
      && node.initializer !== undefined
      && ts.isStringLiteral(node.initializer)
      && visible(node.initializer.text)) {
      errors.push(`${file}: hardcoded ${node.name.getText(source)} ${JSON.stringify(node.initializer.text)}`)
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
    .filter(file => file.replace(/\\/g, '/').includes('/src/client/') && /\.(?:ts|tsx)$/.test(file))
  if (files.length === 0) {
    console.error(`${GATE}: no client UI sources found; client UI i18n lane skipped`)
    process.exit(2)
  }
  return report(GATE, files.flatMap(file => checkClientUiText(file, readFileSync(file, 'utf8'))))
}

if (isMain(import.meta.url)) run()
