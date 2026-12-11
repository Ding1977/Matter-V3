import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-agent-note-format'
const PATTERNS = [
  '.agents/notes/proposed/**/*.md',
  '.agents/notes/implemented/**/*.md',
  '.agents/notes/rejected/**/*.md',
  '.agents/notes/archived/**/*.md',
]

/** Validate one Agent Note and return its violations. */
export function checkNote(file: string, text: string): string[] {
  const errors: string[] = []
  const lines = text.split(/\r?\n/)
  if (!lines[0]?.startsWith('# Agent Note: ')) errors.push(`${file}: first line must be "# Agent Note: <title>"`)
  if (lines[1] !== '') errors.push(`${file}: second line must be blank`)
  const statusLine = lines[2] ?? ''
  const match = /^Status: (proposed|implemented|rejected)$/.exec(statusLine)
  if (match === null) {
    errors.push(`${file}: third line must be "Status: proposed|implemented|rejected"`)
  } else {
    const lifecycle = file.split('/')[2]
    if (lifecycle !== 'archived' && match[1] !== lifecycle) {
      errors.push(`${file}: status ${match[1]} does not match lifecycle ${lifecycle}`)
    }
  }

  const headings = lines.filter(line => line.startsWith('## '))
  for (const heading of ['## Problem', '## Decision', '## Alternatives considered', '## Consequences']) {
    if (!headings.includes(heading)) errors.push(`${file}: missing required heading ${heading}`)
  }

  const archived = file.startsWith('.agents/notes/archived/')
  const archivedLine = lines.findIndex(line => line.startsWith('Archived: '))
  if (archived && archivedLine === -1) errors.push(`${file}: archived note needs "Archived: YYYY-MM-DD"`)
  if (!archived && archivedLine !== -1) errors.push(`${file}: active note must not carry "Archived:"`)
  if (archived && archivedLine !== -1 && archivedLine !== 3) {
    errors.push(`${file}: "Archived:" must be the fourth line`)
  }

  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no Agent Notes found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkNote(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
