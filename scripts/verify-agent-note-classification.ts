import { isMain, report } from './lib/cli.ts'
import { uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-agent-note-classification'
const PATTERNS = ['.agents/notes/*/*/*.md']

const LIFECYCLES = new Set(['proposed', 'implemented', 'rejected', 'archived'])
const CLASSES = new Set(['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing'])

/** Validate one note's path-encoded classification. */
export function checkPath(file: string): string[] {
  const parts = file.split('/')
  if (parts[0] !== '.agents' || parts[1] !== 'notes') return [`${file}: outside .agents/notes`]
  const lifecycle = parts[2]
  if (!LIFECYCLES.has(lifecycle)) return [`${file}: unknown lifecycle ${lifecycle}`]
  const className = parts[3]
  if (!CLASSES.has(className)) return [`${file}: unknown class ${className}`]
  if (parts.length !== 5) return [`${file}: expected .agents/notes/<lifecycle>/<class>/<date>-<topic>.md`]
  const name = parts[4]
  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
    return [`${file}: filename must be yyyy-mm-dd-kebab-topic.md`]
  }
  const date = name.slice(0, 10)
  if (Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return [`${file}: invalid date ${date}`]
  return []
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no Agent Notes found`)
    process.exit(1)
  }
  return report(GATE, files.flatMap(checkPath))
}

if (isMain(import.meta.url)) run()
