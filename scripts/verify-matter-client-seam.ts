import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-matter-client-seam'
const UI_MATTER_CLIENT = 'packages/client/ui-matter/src/client/'

/** Runtime-only modules that cannot cross into the browser bundle. */
const HOST_ONLY = /^(?:node:|@matter\/(?:storage|storage-sqlite|issue|document|project|blocks)(?:\/|$))/

/** One located source fact. */
interface Finding {
  readonly node: ts.Node
  readonly message: string
}

/** Parse a TypeScript or TSX source file. */
function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/** Visit each module specifier, including dynamic import and require. */
function visitModuleSpecifiers(source: ts.SourceFile, visit: (specifier: string, node: ts.Node) => void): void {
  const walk = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      visit(node.moduleSpecifier.text, node.moduleSpecifier)
    }
    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) {
      const expression = node.expression
      if ((ts.isIdentifier(expression) && expression.text === 'require')
        || expression.kind === ts.SyntaxKind.ImportKeyword) visit(node.arguments[0].text, node.arguments[0])
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
}

/** Render a finding with file, line, column and expectation. */
function render(file: string, source: ts.SourceFile, finding: Finding): string {
  const location = source.getLineAndCharacterOfPosition(finding.node.getStart(source))
  return `${file}:${String(location.line + 1)}:${String(location.character + 1)}: ${finding.message}`
}

/**
 * Reject host-only runtime imports in browser client packages.
 * Shared vocabularies, DTO type entries and generated `/remote` artifacts are
 * browser-safe and intentionally allowed.
 * @param file - repository-relative source path.
 * @param text - source contents.
 * @returns violations.
 */
export function checkClientHostBoundary(file: string, text: string): string[] {
  if (!file.includes('/src/client/')) return []
  const source = parse(file, text)
  const findings: Finding[] = []
  visitModuleSpecifiers(source, (specifier, node) => {
    if (HOST_ONLY.test(specifier)) {
      findings.push({ node, message: `client imports host-only module ${JSON.stringify(specifier)}; keep it behind a Remote seam` })
    }
  })
  return findings.map((finding) => render(file, source, finding))
}

/**
 * The work-item page must reach Host data through `@matter/client-data`, never
 * by mounting a generated Remote contribution or calling fetch itself.
 * @param file - repository-relative source path.
 * @param text - source contents.
 * @returns violations.
 */
export function checkUiMatterDataSeam(file: string, text: string): string[] {
  if (!file.startsWith(UI_MATTER_CLIENT)) return []
  const source = parse(file, text)
  const findings: Finding[] = []
  visitModuleSpecifiers(source, (specifier, node) => {
    if (specifier.endsWith('/remote')) {
      findings.push({ node, message: `page imports generated Remote ${JSON.stringify(specifier)}; use the shared matterData service` })
    }
  })
  const walk = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === 'remote') {
        findings.push({ node, message: 'page reaches ctx.remote directly; use the shared matterData service' })
      }
      if (node.name.text === '$mount' && ts.isCallExpression(node.parent) && node.parent.expression === node) {
        findings.push({ node, message: 'page mounts a generated Remote contribution; @matter/client-data owns mounting' })
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'fetch') {
      findings.push({ node, message: 'page calls fetch directly; use the shared matterData service' })
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
  return findings.map((finding) => render(file, source, finding))
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles([
    'packages/client/**/src/client/**/*.ts',
    'packages/client/**/src/client/**/*.tsx',
  ])
  if (files.length === 0) {
    console.error(`${GATE}: no client source files found`)
    process.exit(1)
  }
  const violations = files.flatMap((file) => {
    const text = readFileSync(join(root, file), 'utf8')
    return [...checkClientHostBoundary(file, text), ...checkUiMatterDataSeam(file, text)]
  })
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
