import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-matter-credential-storage'

/** Identity sources that write credentials. Comments are not part of the tree. */
const SCOPE = [
  'packages/identity/**/src/**/*.ts',
  'packages/api/identity-controller/src/**/*.ts',
  'packages/api/matter-server/src/**/*.ts',
]

/** Stored field → the only shapes allowed to produce it. */
const RULES: Readonly<Record<string, readonly string[]>> = {
  tokenHash: ['hashToken'],
  passwordHash: ['hash', 'hashPassword'],
}

/** Call targets considered logging sinks. */
const LOG_TARGETS = /\b(console\.(?:log|info|warn|error|debug)|process\.std(?:out|err)\.write|logger\.\w+|log\.\w+)\s*\(/

/**
 * Identifiers that carry credential material and must not be passed to a log
 * sink. Suffix allow-lists keep non-secret metadata (`tokenId`, `tokenHash`,
 * `passwordUpdatedAt`, `sessionCount`) printable for diagnostics.
 * @param name - identifier text.
 * @returns whether it names credential material.
 */
function isSensitiveIdentifier(name: string): boolean {
  if (/(Id|Ids|Hash|At|Count|Name|Kind|Length|Ttl|Type|Scope|Scopes|Expires|Status|Policy)$/.test(name)) return false
  return /(password|passwd|secret|token|authorization|cookie|session|csrf)/i.test(name)
}

/**
 * Collect sensitive identifiers referenced inside one call target's arguments.
 * @param source - parsed file.
 * @param call - call expression.
 * @returns matching identifier names.
 */
function sensitiveArgsOf(source: ts.SourceFile, call: ts.CallExpression): string[] {
  const names: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isSensitiveIdentifier(node.text)) names.push(node.text)
    ts.forEachChild(node, visit)
  }
  for (const argument of call.arguments) visit(argument)
  return names
}

/**
 * Find credential identifiers passed to a logging call.
 * @param source - parsed file.
 * @returns error messages.
 */
function checkLogLeaks(source: ts.SourceFile, file: string): string[] {
  const errors: string[] = []
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return
    const shown = node.getText(source)
    if (!LOG_TARGETS.test(shown)) return
    const names = [...new Set(sensitiveArgsOf(source, node))]
    if (names.length > 0) {
      errors.push(`${file}:${String(lineOf(source, node))}: logging call passes credential identifier(s): ${names.join(', ')}`)
    }
  })
  return errors
}

/**
 * Find credential fields assigned from something that is not a hasher call.
 *
 * The rule is deliberately narrow: it flags a plaintext identifier (`tokenHash:
 * secret`), which is the regression that matters. A call expression, a
 * conditional or a member access is left alone so wrapping a hasher never trips
 * the gate. Shorthand `{ tokenHash }` is not flagged either: the binding is a
 * local whose initializer the property carries no reference to, and the field
 * name itself already says "this is the hash".
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkCredentialStorage(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []

  walk(source, (node) => {
    if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name)) return
    const field = node.name.text
    const allowed = RULES[field]
    if (allowed === undefined) return
    const init = node.initializer
    if (!ts.isIdentifier(init)) return
    const looksHashed = allowed.some(prefix => init.text.toLowerCase().includes(prefix.toLowerCase()))
    if (!looksHashed) {
      errors.push(`${file}:${String(lineOf(source, node))}: "${field}" is assigned a value named "${init.text}"; hash it first (${allowed.join(' / ')})`)
    }
  })
  errors.push(...checkLogLeaks(source, file))
  return errors
}

if (isMain(import.meta.url)) {
  runAstGate(GATE, SCOPE, checkCredentialStorage)
}
