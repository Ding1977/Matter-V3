import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-coverage-exempt-heavy'
const MANIFEST = process.env.COVERAGE_EXEMPTIONS ?? 'scripts/coverage-exemptions.json'

/** One heavy file exempted from a direct unit spec. */
export interface Exemption {
  file?: unknown
  reason?: unknown
  lane?: unknown
}

/** The exemption manifest read by this gate. */
export interface ExemptionManifest {
  heavyLines?: unknown
  exemptions?: unknown
}

/** Filesystem and workspace facts the manifest is checked against. */
export interface ExemptionContext {
  /** Line count of a repository file, or null when it does not exist. */
  lines: (file: string) => number | null
  /** Whether a direct self-test exists for a repository file. */
  hasSpec: (file: string) => boolean
  /** Package scripts a lane may name. */
  scripts: Set<string>
}

/** The self-test path for one source file. */
export function specPathFor(file: string): string {
  return file.replace(/\.ts$/, '.spec.ts')
}

/** Validate the manifest against the heavy corpus and workspace facts. */
export function checkExemptions(
  manifest: ExemptionManifest,
  heavy: string[],
  context: ExemptionContext,
): string[] {
  const errors: string[] = []
  const { heavyLines, exemptions } = manifest
  if (typeof heavyLines !== 'number' || !Number.isInteger(heavyLines) || heavyLines < 1) {
    errors.push('heavyLines must be a positive integer')
  }
  if (!Array.isArray(exemptions)) {
    errors.push('exemptions must be an array')
    return errors
  }
  const threshold = typeof heavyLines === 'number' ? heavyLines : 0
  const exempted = new Set<string>()
  for (const raw of exemptions) {
    const entry = raw as Exemption
    const file = typeof entry.file === 'string' ? entry.file : ''
    if (!/^scripts\/.+\.ts$/.test(file)) {
      errors.push(`exemption file ${JSON.stringify(entry.file)} must be a scripts/**/*.ts path`)
      continue
    }
    if (exempted.has(file)) errors.push(`${file}: duplicate exemption`)
    exempted.add(file)
    const lines = context.lines(file)
    if (lines === null) {
      errors.push(`${file}: exempted file does not exist`)
      continue
    }
    if (lines < threshold) {
      errors.push(`${file}: only ${lines} lines, below the ${threshold}-line heavy threshold; test it directly`)
    }
    if (context.hasSpec(file)) {
      errors.push(`${file}: has ${specPathFor(file)}; drop the exemption instead of hiding its coverage`)
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 20) {
      errors.push(`${file}: reason must explain the substitute coverage in at least 20 characters`)
    }
    if (typeof entry.lane !== 'string' || !context.scripts.has(entry.lane)) {
      errors.push(`${file}: lane ${JSON.stringify(entry.lane)} is not a package.json script`)
    }
  }
  for (const file of heavy) {
    if (context.hasSpec(file) || exempted.has(file)) continue
    errors.push(`${file}: heavy file has no self-test and no exemption entry`)
  }
  return errors
}

/** Count lines in a UTF-8 file. */
function countLines(file: string): number | null {
  if (!existsSync(join(root, file))) return null
  return readFileSync(join(root, file), 'utf8').split('\n').length
}

/** Package script names from the root manifest. */
function packageScripts(): Set<string> {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>
  }
  return new Set(Object.keys(manifest.scripts ?? {}))
}

/** Run the gate. */
export function run(): never {
  const manifestPath = join(root, MANIFEST)
  if (!existsSync(manifestPath)) {
    console.error(`${GATE}: ${MANIFEST} absent; coverage exemption lane skipped`)
    process.exit(2)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ExemptionManifest
  const threshold = typeof manifest.heavyLines === 'number' ? manifest.heavyLines : 0
  const corpus = uniqueRepoFiles(['scripts/**/*.ts'])
    .filter(file => !file.endsWith('.spec.ts') && !file.includes('/__fixtures__/'))
  const heavy = corpus.filter(file => (countLines(file) ?? 0) >= threshold)
  if (heavy.length === 0) {
    console.error(`${GATE}: no files reach the heavy threshold; coverage exemption lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkExemptions(manifest, heavy, {
    lines: countLines,
    hasSpec: file => existsSync(join(root, specPathFor(file))),
    scripts: packageScripts(),
  }))
}

if (isMain(import.meta.url)) run()
