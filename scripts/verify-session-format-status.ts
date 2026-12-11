import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-session-format-status'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Session format status source. */
export interface SessionFormatStatus {
  current?: unknown
  supported?: unknown
  schema?: unknown
}

/** Validate the current session format status. */
export function checkSessionFormatStatus(
  status: SessionFormatStatus,
  schemaExists: (file: string) => boolean,
): string[] {
  const errors: string[] = []
  const current = typeof status.current === 'string' ? status.current : ''
  if (!SEMVER.test(current)) errors.push('current must be semver')
  const supported = Array.isArray(status.supported) ? status.supported : []
  if (supported.length === 0) errors.push('supported must be a non-empty array')
  if (supported.length > 0 && !supported.includes(current)) errors.push('supported must include current')
  if (new Set(supported).size !== supported.length) errors.push('supported must be unique')
  for (const version of supported) {
    if (typeof version !== 'string' || !SEMVER.test(version)) errors.push(`supported version ${JSON.stringify(version)} must be semver`)
  }
  const schema = typeof status.schema === 'string' ? status.schema : ''
  if (schema !== `v${current}.schema.json`) {
    errors.push('schema must name the current version schema')
  } else if (!schemaExists(schema)) {
    errors.push(`schema ${schema} does not exist`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.SESSION_FORMAT_STATUS ?? 'docs/session-format-status.json'
  const formatsRel = process.env.PERSISTENCE_FORMATS_ROOT ?? 'docs/persistence-changes/historical-formats'
  const path = join(root, rel)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${rel} absent; session format status lane skipped`)
    process.exit(2)
  }
  const status = JSON.parse(readFileSync(path, 'utf8')) as SessionFormatStatus
  return report(GATE, checkSessionFormatStatus(status, file => existsSync(join(root, formatsRel, file))))
}

if (isMain(import.meta.url)) run()
