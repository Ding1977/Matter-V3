import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { collectFiles, loadCorpus } from './lib/package-gates.ts'

const GATE = 'verify-locale-dictionaries'

/** One locale dictionary file and its flattened key/value map. */
export interface LocaleDictionary {
  file: string
  values: Map<string, string>
}

/** Flatten nested locale JSON into dotted keys. */
export function flattenLocale(value: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    if (prefix !== '' && typeof value === 'string') out.set(prefix, value)
    return out
  }
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`
    for (const [nested, text] of flattenLocale(child, path)) out.set(nested, text)
  }
  return out
}

/** Placeholder names used by one translated value. */
export function placeholders(value: string): string[] {
  return [...new Set([...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(match => match[1]))].sort()
}

/** Reject empty translations anywhere in a dictionary. */
export function checkLocaleValues(dictionary: LocaleDictionary): string[] {
  const errors: string[] = []
  for (const [key, value] of dictionary.values) {
    if (value.trim() === '') errors.push(`${dictionary.file}: ${key} has an empty translation`)
  }
  return errors
}

/** Require the same keys and placeholders as the baseline dictionary. */
export function checkLocaleParity(baseline: LocaleDictionary, other: LocaleDictionary): string[] {
  const errors: string[] = []
  for (const key of baseline.values.keys()) {
    if (!other.values.has(key)) errors.push(`${other.file}: missing key ${key} (baseline ${baseline.file})`)
  }
  for (const key of other.values.keys()) {
    if (!baseline.values.has(key)) errors.push(`${other.file}: extra key ${key} (baseline ${baseline.file})`)
  }
  for (const [key, value] of baseline.values) {
    const translated = other.values.get(key)
    if (translated === undefined) continue
    const expected = placeholders(value)
    const actual = placeholders(translated)
    if (expected.join('|') !== actual.join('|')) {
      errors.push(`${other.file}: ${key} placeholders ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
    }
  }
  return errors
}

/** Load one locale file, reporting malformed JSON as a violation. */
function loadDictionary(file: string): LocaleDictionary | string {
  try {
    return { file, values: flattenLocale(JSON.parse(readFileSync(file, 'utf8'))) }
  } catch (error) {
    return `${file}: invalid locale JSON: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  let dictionaryCount = 0
  for (const pkg of packages) {
    const files = collectFiles(join(pkg.dir, 'locale'), (_, name) => name.endsWith('.json'))
    if (files.length === 0) continue
    const dictionaries: LocaleDictionary[] = []
    for (const file of files.sort()) {
      const loaded = loadDictionary(file)
      if (typeof loaded === 'string') {
        violations.push(loaded)
        continue
      }
      violations.push(...checkLocaleValues(loaded))
      dictionaries.push(loaded)
    }
    if (dictionaries.length < 2) {
      violations.push(`${pkg.rel}: a locale dictionary needs at least two languages to check parity`)
      continue
    }
    dictionaryCount += dictionaries.length
    const baseline = dictionaries.find(dictionary => basename(dictionary.file) === 'en.json') ?? dictionaries[0]
    for (const dictionary of dictionaries) {
      if (dictionary === baseline) continue
      violations.push(...checkLocaleParity(baseline, dictionary))
    }
  }
  if (dictionaryCount === 0) {
    console.error(`${GATE}: no locale dictionaries under the package corpus; locale lane skipped`)
    process.exit(2)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
