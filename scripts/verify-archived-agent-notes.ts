import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-archived-agent-notes'

/** Validate one frozen archived Agent Note. */
export function checkArchivedNote(file: string, text: string): string[] {
  const errors: string[] = []
  const lines = text.split(/\r?\n/)
  if (!lines[0]?.startsWith('# Agent Note: ')) errors.push(`${file}: first line must be "# Agent Note: <title>"`)
  if (lines[2] !== 'Status: implemented') errors.push(`${file}: third line must be "Status: implemented"`)
  if (!/^Archived: \d{4}-\d{2}-\d{2}$/.test(lines[3] ?? '')) errors.push(`${file}: fourth line must be "Archived: YYYY-MM-DD"`)
  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(['.agents/notes/archived/**/*.md'])
  if (files.length === 0) {
    console.error(`${GATE}: no archived Agent Notes found; archived note lane skipped`)
    process.exit(2)
  }
  return report(GATE, files.flatMap(file => checkArchivedNote(file, readFileSync(join(root, file), 'utf8'))))
}

if (isMain(import.meta.url)) run()
