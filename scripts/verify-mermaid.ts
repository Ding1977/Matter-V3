import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-mermaid'
const PATTERNS = ['docs/**/*.md', 'AGENTS.md', '.agents/**/*.md']

/** Diagram kinds accepted by Mermaid's front matter. */
const DIAGRAM_KINDS = new Set([
  'flowchart',
  'graph',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'stateDiagram-v2',
  'erDiagram',
  'journey',
  'gantt',
  'pie',
  'quadrantChart',
  'requirementDiagram',
  'gitGraph',
  'C4Context',
  'mindmap',
  'timeline',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'packet-beta',
  'architecture-beta',
  'kanban',
])

let mermaidPromise: Promise<{ parse: (text: string) => Promise<unknown> }> | null = null

/** Load mermaid with a jsdom window for Node-side parsing. */
async function mermaid(): Promise<{ parse: (text: string) => Promise<unknown> }> {
  if (mermaidPromise === null) {
    mermaidPromise = (async () => {
      const dom = new JSDOM('<!doctype html><html><body></body></html>')
      Object.assign(globalThis, { window: dom.window, document: dom.window.document })
      const { default: parser } = await import('mermaid')
      parser.initialize({ startOnLoad: false })
      return parser
    })()
  }
  return mermaidPromise
}

/** Extract fenced mermaid diagrams with their starting line. */
export function extractMermaid(text: string): { line: number; code: string }[] {
  const lines = text.split(/\r?\n/)
  const blocks: { line: number; code: string }[] = []
  let start = -1
  let code: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (start === -1 && /^```mermaid\s*$/.test(line)) {
      start = index + 2
      code = []
      continue
    }
    if (start !== -1 && /^```\s*$/.test(line)) {
      blocks.push({ line: start, code: code.join('\n') })
      start = -1
      code = []
      continue
    }
    if (start !== -1) code.push(line)
  }
  return blocks
}

/** Validate one diagram's declared kind and non-empty body. */
export function checkDiagram(code: string): string[] {
  const body = code.trim()
  if (body === '') return ['empty mermaid diagram']
  const first = body.split(/\r?\n/)[0].trim().split(/\s+/)[0]
  if (!DIAGRAM_KINDS.has(first)) return [`unknown mermaid diagram kind ${JSON.stringify(first)}`]
  return []
}

/** Validate a diagram with Mermaid's real parser. */
export async function validateDiagram(code: string): Promise<string[]> {
  const structural = checkDiagram(code)
  if (structural.length > 0) return structural
  try {
    await (await mermaid()).parse(code)
    return []
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return [message.split('\n')[0]]
  }
}

/** Run the gate. */
export async function run(): Promise<void> {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no files matched`)
    process.exit(1)
  }
  const blocks = files.flatMap(file =>
    extractMermaid(readFileSync(join(root, file), 'utf8')).map(block => ({ file, ...block })))
  if (blocks.length === 0) {
    console.log(`${GATE}: no mermaid diagrams`)
    process.exit(0)
  }

  const violations: string[] = []
  for (const block of blocks) {
    for (const error of await validateDiagram(block.code)) {
      violations.push(`${block.file}:${block.line}: ${error}`)
    }
  }
  report(GATE, violations)
}

if (isMain(import.meta.url)) void run()
