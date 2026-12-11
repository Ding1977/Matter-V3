import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-persistence-changes'
const MANIFEST = 'records.json'

/** One append-only persistence record entry. */
export interface RecordEntry {
  path: string
  sha256: string
}

/** Hash one record's contents. */
export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Enforce that every record is registered and every registered record is unchanged. */
export function checkPersistence(files: Map<string, string>, entries: RecordEntry[]): string[] {
  const errors: string[] = []
  const registered = new Set<string>()
  for (const entry of entries) {
    if (registered.has(entry.path)) errors.push(`${entry.path}: duplicate manifest entry`)
    registered.add(entry.path)
    const text = files.get(entry.path)
    if (text === undefined) {
      errors.push(`${entry.path}: registered record is missing`)
      continue
    }
    if (hashText(text) !== entry.sha256) errors.push(`${entry.path}: record changed; persistence changes are append-only`)
  }
  for (const path of files.keys()) {
    if (!registered.has(path)) errors.push(`${path}: unregistered record; append it to ${MANIFEST}`)
  }
  return errors
}

function walk(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  const visit = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      if (statSync(path).isDirectory()) visit(path)
      else if (entry.endsWith('.md') && entry !== 'README.md') {
        files.set(relative(dir, path).split('\\').join('/'), readFileSync(path, 'utf8'))
      }
    }
  }
  visit(dir)
  return files
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.PERSISTENCE_ROOT ?? 'docs/persistence-changes'
  const base = join(root, rel)
  const manifestPath = join(base, MANIFEST)
  if (!existsSync(base) || !existsSync(manifestPath)) {
    console.error(`${GATE}: ${rel}/${MANIFEST} absent; persistence-history lane skipped`)
    process.exit(2)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { records?: RecordEntry[] }
  if (!Array.isArray(manifest.records)) {
    console.error(`${GATE}: ${rel}/${MANIFEST} must contain a records array`)
    process.exit(1)
  }
  return report(GATE, checkPersistence(walk(base), manifest.records))
}

if (isMain(import.meta.url)) run()
