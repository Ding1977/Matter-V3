import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Paragraph } from 'mdast'
import { isMain, report } from './lib/cli.ts'
import { parseMarkdown, visitMarkdown } from './lib/markdown.ts'
import { requireFiles, root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-md-wrap'

/** Files whose prose paragraphs must each stay on one physical line. */
const PATTERNS = [
  'README.md',
  'AGENTS.md',
  'docs/**/*.md',
  '.agents/notes/**/*.md',
  '.agents/skills/**/*.md',
  'plugins/dsh-mail/README.md',
  'plugins/dsh-mail/docs/**/*.md',
  'plugins/dsh-mail/.agents/**/*.md',
]

/** A hard-wrapped paragraph located in source. */
export interface HardWrap {
  line: number
  text: string
}

/**
 * Find paragraphs spanning more than one physical line.
 * GFM AST distinguishes paragraphs from tables, code, and headings, so list
 * items and blockquotes are checked but structural newlines are not.
 */
export function findHardWraps(text: string): HardWrap[] {
  const tree = parseMarkdown(text)
  const wraps: HardWrap[] = []
  visitMarkdown(tree, 'paragraph', (node: Paragraph) => {
    const start = node.position?.start.line
    const end = node.position?.end.line
    if (start === undefined || end === undefined || end <= start) return
    wraps.push({ line: start, text: node.position === undefined ? '' : text.split('\n')[start - 1] ?? '' })
  })
  return wraps
}

/** Run the gate against the repository. */
export function run(): never {
  const files = requireFiles(uniqueRepoFiles(PATTERNS), GATE, PATTERNS)
  const violations: string[] = []
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const wrap of findHardWraps(text)) {
      violations.push(`${file}:${wrap.line}: paragraph spans multiple lines: ${wrap.text.trim().slice(0, 80)}`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
