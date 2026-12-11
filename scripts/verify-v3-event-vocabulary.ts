import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { catalogSourceRoot } from './lib/catalog-specs.ts'

const GATE = 'verify-v3-event-vocabulary'
const SOURCE = 'v3-event-vocabulary.json'

/** One v3 event declaration. */
export interface V3Event {
  name?: unknown
  version?: unknown
  payload?: unknown
}

/** Validate the v3 event vocabulary. */
export function checkV3Events(events: V3Event[]): string[] {
  const errors: string[] = []
  if (events.length === 0) errors.push('vocabulary must declare at least one event')
  const names = new Set<string>()
  for (const event of events) {
    const name = typeof event.name === 'string' ? event.name : ''
    if (!/^[a-z][a-z0-9]*(?:\.[a-z0-9]+)+$/.test(name)) {
      errors.push(`event ${JSON.stringify(event.name)} must be dotted lowercase`)
    }
    if (names.has(name)) errors.push(`duplicate event ${name}`)
    names.add(name)
    if (event.version !== 3) errors.push(`event ${name || '(unknown)'}: version must be 3`)
    if (!Array.isArray(event.payload) || event.payload.length === 0) {
      errors.push(`event ${name || '(unknown)'}: payload must be a non-empty array`)
      continue
    }
    const fields = new Set<string>()
    for (const field of event.payload) {
      if (typeof field !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(field)) {
        errors.push(`event ${name}: payload field ${JSON.stringify(field)} must be a camelCase identifier`)
        continue
      }
      if (fields.has(field)) errors.push(`event ${name}: duplicate payload field ${field}`)
      fields.add(field)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const sourceRoot = catalogSourceRoot()
  if (sourceRoot === null) {
    console.error(`${GATE}: ${process.env.CATALOG_SOURCE_ROOT ?? 'runtime/catalogs'}/ absent; v3 event lane skipped`)
    process.exit(2)
  }
  const path = join(sourceRoot.abs, SOURCE)
  if (!existsSync(path)) {
    console.error(`${GATE}: missing ${sourceRoot.rel}/${SOURCE}; v3 event lane skipped`)
    process.exit(2)
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { events?: V3Event[] }
  if (!Array.isArray(parsed.events)) {
    console.error(`${GATE}: ${sourceRoot.rel}/${SOURCE} must contain an events array`)
    process.exit(1)
  }
  return report(GATE, checkV3Events(parsed.events))
}

if (isMain(import.meta.url)) run()
