import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-matter-authorization-branch'

/**
 * Files that make authorization decisions.
 *
 * The kernel is where "who may do this" is answered; a member-kind comparison
 * anywhere in here means the matrix grew a second, unaudited axis.
 */
const SCOPE = ['packages/identity/authorize/src/**/*.ts']

/** Property and column names that carry the member kind. */
const FORBIDDEN_NAMES = new Set(['memberKind', 'member_kind', 'memberType', 'agentOnly', 'humanOnly'])

/** Literal member-kind values; a comparison against one is a branch on kind. */
const FORBIDDEN_VALUES = new Set(['agent', 'human'])

/**
 * Walk one file's syntax tree looking for a branch on member kind.
 *
 * Comments are not part of the tree, so explanatory prose never trips the gate.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkAuthorizationBranch(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true)
  const errors: string[] = []
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

  const visit = (node: ts.Node): void => {
    // Any property access / identifier named after the member kind.
    if (ts.isPropertyAccessExpression(node) && FORBIDDEN_NAMES.has(node.name.text)) {
      errors.push(`${file}:${String(lineOf(node))}: authorization reads "${node.name.text}"; the matrix has no member-kind axis`)
    }
    if (ts.isIdentifier(node) && FORBIDDEN_NAMES.has(node.text)) {
      errors.push(`${file}:${String(lineOf(node))}: authorization mentions "${node.text}"; the matrix has no member-kind axis`)
    }
    // Any comparison against a member-kind literal.
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      const compares = operator === ts.SyntaxKind.EqualsEqualsEqualsToken
        || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
        || operator === ts.SyntaxKind.EqualsEqualsToken
        || operator === ts.SyntaxKind.ExclamationEqualsToken
      const literal = ts.isStringLiteral(node.right) ? node.right.text : undefined
      if (compares && literal !== undefined && FORBIDDEN_VALUES.has(literal)) {
        errors.push(`${file}:${String(lineOf(node))}: authorization compares against "${literal}"; use the role matrix`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(SCOPE)
  if (files.length === 0) {
    console.error(`${GATE}: no authorization sources found; the gate is looking at nothing`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkAuthorizationBranch(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
