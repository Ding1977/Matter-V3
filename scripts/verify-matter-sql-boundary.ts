import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const GATE = 'verify-matter-sql-boundary'

/** The only package allowed to contain SQL or talk to the SQLite driver. */
const OWNER = 'packages/storage/storage-sqlite/'

/**
 * Packages this gate governs. Vendor state readers under `packages/llm/` open
 * third-party databases that Matter does not write, so they stay outside the
 * Matter store boundary.
 */
const SCOPE = ['packages/storage/', 'packages/pm/', 'packages/kb/', 'packages/api/', 'packages/client/', 'apps/']

/** SQL statement openers that must not appear outside the owner. */
// `SELECT ... FROM` rather than `SELECT ` alone: UI copy such as "Select all" is not SQL
// and used to trip this lane.
const SQL = /\b(CREATE\s+TABLE|CREATE\s+(?:UNIQUE\s+)?(?:VIRTUAL\s+)?(?:TABLE|INDEX)|INSERT\s+INTO|UPDATE\s+[A-Za-z_]\w*\s+SET|DELETE\s+FROM|SELECT\s+[\w*][\w*.,\s]*?\sFROM\s|PRAGMA\s+\w+|VACUUM\s+INTO)/i

/** Driver handles that must not appear outside the owner. */
const DRIVER = /\bDatabaseSync\b|\bdb\.prepare\s*\(|\bprepare\s*\(\s*['"`]/

/**
 * Find SQL or driver usage in one file.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkSqlBoundary(file: string, text: string): string[] {
  if (file.startsWith(OWNER)) return []
  if (!SCOPE.some(prefix => file.startsWith(prefix))) return []
  const code = stripComments(text)
  const errors: string[] = []
  if (DRIVER.test(code)) errors.push(`${file}: uses the SQLite driver outside ${OWNER}`)
  if (SQL.test(code)) errors.push(`${file}: contains SQL outside ${OWNER}`)
  return errors
}

/**
 * Drop comments so documentation prose is not read as a statement.
 * @param text - source text.
 * @returns source without block and line comments.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(['packages/**/src/**/*.ts', 'apps/**/src/**/*.ts'])
  if (files.length === 0) {
    console.error(`${GATE}: no source files found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkSqlBoundary(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
