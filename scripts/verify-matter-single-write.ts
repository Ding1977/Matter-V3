import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const GATE = 'verify-matter-single-write'

/** The only package allowed to open the database. */
const OPENER = 'packages/storage/storage-sqlite/'

/** Packages allowed to mount the provider: transport adapters and tests. */
const MOUNTERS = ['packages/api/', 'packages/test-support/', 'apps/']

/**
 * Packages this gate governs; vendor state readers under `packages/llm/` open
 * third-party databases Matter never writes.
 */
const SCOPE = ['packages/storage/', 'packages/pm/', 'packages/kb/', 'packages/api/', 'packages/client/', 'apps/']

/**
 * Find a second write path in one file.
 * @param file - repository-relative path.
 * @param text - file contents.
 * @returns violations.
 */
export function checkSingleWrite(file: string, text: string): string[] {
  if (!file.startsWith(OPENER) && !SCOPE.some(prefix => file.startsWith(prefix))) return []
  const errors: string[] = []
  const opensDriver = /from\s+["']node:sqlite["']/.test(text)
  if (opensDriver && !file.startsWith(OPENER)) {
    errors.push(`${file}: opens node:sqlite outside ${OPENER}`)
  }
  const mountsProvider = /from\s+["']@matter\/storage-sqlite["']/.test(text)
  if (mountsProvider && !MOUNTERS.some(prefix => file.startsWith(prefix)) && !file.startsWith('scripts/')) {
    errors.push(`${file}: mounts @matter/storage-sqlite outside ${MOUNTERS.join(', ')}`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(['packages/**/src/**/*.ts', 'apps/**/src/**/*.ts'])
  if (files.length === 0) {
    console.error(`${GATE}: no source files found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkSingleWrite(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
