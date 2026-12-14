import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-matter-presence-memory'

/** Presence sources; the whole package must stay memory-only. */
const SCOPE = ['packages/interaction/presence/src/**/*.ts']

/** Modules that would let presence reach a database. */
const FORBIDDEN_MODULES = ['@matter/storage', '@matter/storage-sqlite', 'node:sqlite']

/** Identifiers that mean "this got written down". */
const FORBIDDEN_NAMES = ['activity', 'activityStore']

/**
 * Find anything in presence that could persist.
 *
 * Imports are the real boundary (no storage import means no store to call), and
 * the identifier check catches the indirect route of passing one in.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkPresenceMemory(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []

  walk(source, (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      if (FORBIDDEN_MODULES.some(forbidden => specifier === forbidden || specifier.startsWith(`${forbidden}/`))) {
        errors.push(`${file}:${String(lineOf(source, node))}: presence must not import ${specifier}; it is memory-only`)
      }
    }
    if (ts.isIdentifier(node) && FORBIDDEN_NAMES.includes(node.text)) {
      errors.push(`${file}:${String(lineOf(source, node))}: presence mentions "${node.text}"; presence must not be persisted`)
    }
  })
  return errors
}

if (isMain(import.meta.url)) {
  runAstGate(GATE, SCOPE, checkPresenceMemory)
}
