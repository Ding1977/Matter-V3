import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-matter-content-contract'

/** Property names that expose block structure. */
const STRUCTURE_FIELDS = new Set(['blocks', 'blocksJson'])

/** Interface suffix allowed to carry structure. */
const EDITOR_SUFFIX = 'EditorDto'

/**
 * Find block structure exposed on a non-editor wire shape.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkContentContract(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true)
  const errors: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node)) {
      const name = node.name.text
      const isOutput = name.endsWith('Dto') && !name.endsWith(EDITOR_SUFFIX)
      if (!isOutput) {
        ts.forEachChild(node, visit)
        return
      }
      const exposesStructure = node.members.some(member => {
        const memberName = member.name !== undefined && ts.isIdentifier(member.name) ? member.name.text : ''
        return STRUCTURE_FIELDS.has(memberName)
      })
      if (exposesStructure) {
        errors.push(`${file}: ${name} exposes block structure; only *${EDITOR_SUFFIX} may carry it`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(['packages/api/*-controller/src/dto.ts'])
  if (files.length === 0) {
    console.error(`${GATE}: no controller wire shapes found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkContentContract(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
