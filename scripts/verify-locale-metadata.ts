import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-locale-metadata'
const BASE = 'en.json'

/** Flatten a locale JSON object into dotted keys. */
export function flattenLocale(value: unknown, prefix = ''): Map<string, string> {
  const entries = new Map<string, string>()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return entries
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`
    if (typeof child === 'string') entries.set(path, child)
    else for (const [nestedKey, nestedValue] of flattenLocale(child, path)) entries.set(nestedKey, nestedValue)
  }
  return entries
}

/** Compare one locale against the base locale. */
export function checkLocalePair(base: Map<string, string>, other: Map<string, string>): string[] {
  const errors: string[] = []
  for (const key of base.keys()) {
    if (!other.has(key)) errors.push(`missing key ${key}`)
    else if (other.get(key) === '') errors.push(`empty value for ${key}`)
  }
  for (const key of other.keys()) {
    if (!base.has(key)) errors.push(`extra key ${key}`)
  }
  return errors
}

function localeFiles(pkg: PackageInfo): string[] {
  try {
    return readdirSync(join(pkg.dir, 'locale')).filter(file => file.endsWith('.json')).sort()
  } catch (_missingLocale) {
    // No locale directory: not a localized package.
    return []
  }
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const localized = packages.filter(pkg => localeFiles(pkg).length > 0)
  if (localized.length === 0) {
    console.error(`${GATE}: no packages with locale/ found; locale metadata lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const pkg of localized) {
    const files = localeFiles(pkg)
    if (!files.includes(BASE)) {
      violations.push(`${pkg.rel}: locale/ must include ${BASE}`)
      continue
    }
    if (files.length < 2) violations.push(`${pkg.rel}: locale/ needs at least two locales`)
    const base = flattenLocale(JSON.parse(readFileSync(join(pkg.dir, 'locale', BASE), 'utf8')))
    for (const file of files) {
      if (!/^[a-z]{2}(?:-[A-Z]{2})?\.json$/.test(file)) violations.push(`${pkg.rel}: invalid locale filename ${file}`)
      if (file === BASE) continue
      const other = flattenLocale(JSON.parse(readFileSync(join(pkg.dir, 'locale', file), 'utf8')))
      for (const error of checkLocalePair(base, other)) violations.push(`${pkg.rel}/${file}: ${error}`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
