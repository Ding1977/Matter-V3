import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { parseTypeScript } from './lib/ast.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-type-equiv'
const PATTERNS = ['docs/**/*.md', 'AGENTS.md', '.agents/**/*.md']

/** One pasted declaration and its source owner. */
export interface TypeEquivFence {
  line: number
  from: string
  body: string
}

/** Extract `ts type-equiv` fences with their `// from: path#Symbol` directive. */
export function extractTypeEquiv(text: string): TypeEquivFence[] {
  const lines = text.split(/\r?\n/)
  const fences: TypeEquivFence[] = []
  let start = -1
  let body: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (start === -1 && /^```ts\s+type-equiv\s*$/.test(line)) {
      start = index + 2
      body = []
      continue
    }
    if (start !== -1 && /^```\s*$/.test(line)) {
      const directive = /^\/\/ from: (\S+)#(\S+)$/.exec(body[0]?.trim() ?? '')
      fences.push({
        line: start,
        from: directive === null ? '' : `${directive[1]}#${directive[2]}`,
        body: body.slice(directive === null ? 0 : 1).join('\n'),
      })
      start = -1
      body = []
      continue
    }
    if (start !== -1) body.push(line)
  }
  return fences
}

/** Normalize whitespace so pasted formatting does not decide equality. */
export function normalizeDeclaration(text: string): string {
  return text
    .replace(/\/\/ from: \S+#\S+/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}();:,=|])\s*/g, '$1')
    .replace(/;+$/, '')
    .trim()
}

/** Compare one fence against the declaration named by its directive. */
export function checkTypeEquiv(fence: TypeEquivFence, read: (file: string) => string | null): string[] {
  if (fence.from === '') return ['missing // from: <path>#<Symbol> directive']
  const [file, symbol] = fence.from.split('#')
  const sourceText = read(file)
  if (sourceText === null) return [`source ${file} not found`]
  const source = parseTypeScript(file, sourceText)
  let found: ts.Node | undefined
  for (const statement of source.statements) {
    const name = (statement as { name?: ts.Node }).name
    if (name !== undefined && ts.isIdentifier(name) && name.text === symbol) {
      found = statement
      break
    }
  }
  if (found === undefined) return [`symbol ${symbol} not found in ${file}`]
  if (normalizeDeclaration(found.getText(source)) !== normalizeDeclaration(fence.body)) {
    return [`pasted declaration differs from ${file}#${symbol}`]
  }
  return []
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no documentation found`)
    process.exit(1)
  }
  const violations: string[] = []
  let totalFences = 0
  for (const file of files) {
    for (const fence of extractTypeEquiv(readFileSync(join(root, file), 'utf8'))) {
      totalFences += 1
      for (const error of checkTypeEquiv(fence, path => {
        try {
          return readFileSync(join(root, path), 'utf8')
        } catch {
          return null
        }
      })) {
        violations.push(`${file}:${fence.line}: ${error}`)
      }
    }
  }
  if (violations.length === 0) console.log(`${GATE}: ${totalFences} fence(s) checked`)
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
