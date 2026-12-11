import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { checkLocalePair, flattenLocale } from './verify-locale-metadata.ts'

const GATE = 'verify-installer-locales'
const BASE = 'en.json'
const REQUIRED = ['installer.title', 'installer.next', 'installer.finish']

/** Check required installer keys exist in the base locale. */
export function checkInstallerBase(base: Map<string, string>): string[] {
  return REQUIRED.filter(key => !base.has(key)).map(key => `missing required installer key ${key}`)
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.INSTALLER_LOCALE_ROOT ?? 'installer/locales'
  const baseDir = join(root, rel)
  if (!existsSync(baseDir)) {
    console.error(`${GATE}: ${rel}/ absent; installer locale lane skipped`)
    process.exit(2)
  }
  const files = readdirSync(baseDir).filter(file => file.endsWith('.json')).sort()
  if (!files.includes(BASE)) {
    console.error(`${GATE}: ${rel}/ must include ${BASE}`)
    process.exit(1)
  }
  const violations: string[] = []
  if (files.length < 2) violations.push(`${rel}/ needs at least two locales`)
  const base = flattenLocale(JSON.parse(readFileSync(join(baseDir, BASE), 'utf8')))
  violations.push(...checkInstallerBase(base))
  for (const file of files) {
    if (!/^[a-z]{2}(?:-[A-Z]{2})?\.json$/.test(file)) violations.push(`${rel}/${file}: invalid locale filename`)
    if (file === BASE) continue
    const other = flattenLocale(JSON.parse(readFileSync(join(baseDir, file), 'utf8')))
    for (const error of checkLocalePair(base, other)) violations.push(`${rel}/${file}: ${error}`)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
