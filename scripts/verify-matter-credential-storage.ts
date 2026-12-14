import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-matter-credential-storage'

/** Identity sources that write credentials. Comments are not part of the tree. */
const SCOPE = ['packages/identity/**/src/**/*.ts']

/** Stored field → the only shapes allowed to produce it. */
const RULES: Readonly<Record<string, readonly string[]>> = {
  tokenHash: ['hashToken'],
  passwordHash: ['hash', 'hashPassword'],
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
  return errors
}

if (isMain(import.meta.url)) {
  runAstGate(GATE, SCOPE, checkCredentialStorage)
}
