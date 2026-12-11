import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-persistence-formats'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** One historical format field. */
export interface FormatField {
  name?: unknown
  type?: unknown
}

/** One historical format schema. */
export interface FormatSchema {
  version?: unknown
  fields?: FormatField[]
}

/** Validate one historical format schema. */
export function checkFormat(file: string, expectedVersion: string, schema: FormatSchema): string[] {
  const errors: string[] = []
  if (!SEMVER.test(expectedVersion)) errors.push(`${file}: version in filename must be semver`)
  if (typeof schema.version !== 'string' || !SEMVER.test(schema.version)) {
    errors.push(`${file}: version must be semver`)
  } else if (schema.version !== expectedVersion) {
    errors.push(`${file}: filename version ${expectedVersion} != schema version ${schema.version}`)
  }
  if (!Array.isArray(schema.fields) || schema.fields.length === 0) {
    errors.push(`${file}: fields must be a non-empty array`)
    return errors
  }
  const names = new Set<string>()
  for (const field of schema.fields) {
    const name = typeof field.name === 'string' ? field.name : ''
    const type = typeof field.type === 'string' ? field.type : ''
    if (name === '') errors.push(`${file}: field name must be non-empty`)
    if (type === '') errors.push(`${file}: field ${name || '(unknown)'}: type must be non-empty`)
    if (names.has(name)) errors.push(`${file}: duplicate field ${name}`)
    names.add(name)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.PERSISTENCE_FORMATS_ROOT ?? 'docs/persistence-changes/historical-formats'
  const base = join(root, rel)
  if (!existsSync(base)) {
    console.error(`${GATE}: ${rel}/ absent; persistence formats lane skipped`)
    process.exit(2)
  }
  const files = readdirSync(base).filter(file => /^v[^/]+\.schema\.json$/.test(file)).sort()
  if (files.length === 0) {
    console.error(`${GATE}: no v*.schema.json under ${rel}/`)
    process.exit(2)
  }
  const violations: string[] = []
  const versions = new Set<string>()
  for (const file of files) {
    const expected = file.slice(1, -'.schema.json'.length)
    if (versions.has(expected)) violations.push(`${rel}/${file}: duplicate version ${expected}`)
    versions.add(expected)
    const schema = JSON.parse(readFileSync(join(base, file), 'utf8')) as FormatSchema
    violations.push(...checkFormat(`${rel}/${file}`, expected, schema))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
