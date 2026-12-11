import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/cli.ts'
import { root, runTextGate } from './lib/repo-files.ts'

const GATE = 'verify-doc-refs'

const PATTERNS = [
  'AGENTS.md',
  'docs/**/*.md',
  '.agents/**/*.md',
  'scripts/**/*.ts',
]

const REFERENCE = /(?<![\w/.-])((?:docs|\.agents)\/[A-Za-z0-9._/-]+\.md)/g

/** Find repository-relative Markdown references in one text. */
export function findDocRefs(text: string): string[] {
  const refs = new Set<string>()
  for (const match of text.matchAll(REFERENCE)) refs.add(match[1])
  return [...refs].sort()
}

/** Run the gate. */
export function run(): never {
  return runTextGate(GATE, PATTERNS, (file, text) => findDocRefs(text)
    .filter(ref => !existsSync(join(root, ref)))
    .map(ref => `${file}: broken documentation reference ${ref}`), { includeArchived: true })
}

if (isMain(import.meta.url)) run()
