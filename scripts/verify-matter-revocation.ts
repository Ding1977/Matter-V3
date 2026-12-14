import ts from 'typescript'
import { isMain } from './lib/cli.ts'
import { lineOf, parseTypeScript, runAstGate, walk } from './lib/ast.ts'

const GATE = 'verify-matter-revocation'

/** Identity sources that mutate membership. */
const SCOPE = ['packages/identity/**/src/**/*.ts']

/**
 * Methods that change a membership. Each must invalidate the snapshot cache in
 * the same body, or a revoked member keeps working until the process restarts.
 */
const MUTATORS = ['addMember', 'setRole', 'removeMember']

/** The call that makes the change visible on the next decision. */
const INVALIDATE = 'invalidate'

/**
 * Find a membership mutation that never invalidates.
 *
 * The service is an object literal, so its methods are shorthand:
 * `setRole(input) { … }`. Checking only `setRole: function() {}` made the gate
 * pass on the real file while inspecting nothing.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkRevocation(file: string, text: string): string[] {
  const source = parseTypeScript(file, text)
  const errors: string[] = []

  walk(source, (node) => {
    if (!ts.isMethodDeclaration(node) || !ts.isIdentifier(node.name)) return
    if (!MUTATORS.includes(node.name.text)) return
    const body = node.body === undefined ? '' : node.body.getText(source)
    if (!body.includes(INVALIDATE)) {
      errors.push(`${file}:${String(lineOf(source, node))}: "${node.name.text}" mutates membership without calling ${INVALIDATE}()`)
    }
  })
  return errors
}

if (isMain(import.meta.url)) {
  runAstGate(GATE, SCOPE, checkRevocation)
}
