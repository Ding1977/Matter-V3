import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { readFrontmatter } from './lib/frontmatter.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-persistence-releases'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** Validate one release comparison record. */
export function checkRelease(
  file: string,
  data: Record<string, unknown>,
  body: string,
  formatExists: (version: string) => boolean,
): string[] {
  const errors: string[] = []
  const version = typeof data.version === 'string' ? data.version : ''
  const format = typeof data.format === 'string' ? data.format : ''
  if (!SEMVER.test(version)) errors.push(`${file}: version must be semver`)
  if (!SEMVER.test(format)) errors.push(`${file}: format must be semver`)
  else if (!formatExists(format)) errors.push(`${file}: format v${format} has no schema`)
  const lines = body.split(/\r?\n/)
  if (!lines.some(line => line.startsWith('# '))) errors.push(`${file}: body needs a level-1 title`)
  if (!lines.includes('## Changes')) errors.push(`${file}: missing "## Changes"`)
  if (!lines.includes('## Compatibility')) errors.push(`${file}: missing "## Compatibility"`)
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.PERSISTENCE_RELEASES_ROOT ?? 'docs/persistence-changes/releases'
  const formatsRel = process.env.PERSISTENCE_FORMATS_ROOT ?? 'docs/persistence-changes/historical-formats'
  const base = join(root, rel)
  const formats = join(root, formatsRel)
  if (!existsSync(base) || !existsSync(formats)) {
    console.error(`${GATE}: ${rel}/ or ${formatsRel}/ absent; persistence releases lane skipped`)
    process.exit(2)
  }
  const files = readdirSync(base).filter(file => /^v[^/]+\.md$/.test(file)).sort()
  if (files.length === 0) {
    console.error(`${GATE}: no v*.md under ${rel}/`)
    process.exit(2)
  }
  const violations: string[] = []
  const versions = new Set<string>()
  for (const file of files) {
    const expected = file.slice(1, -'.md'.length)
    if (versions.has(expected)) violations.push(`${rel}/${file}: duplicate version ${expected}`)
    versions.add(expected)
    const source = readFileSync(join(base, file), 'utf8')
    const { data, body } = readFrontmatter(source)
    const version = typeof data.version === 'string' ? data.version : ''
    if (version !== expected) violations.push(`${rel}/${file}: filename version ${expected} != frontmatter version ${version || '(missing)'}`)
    violations.push(...checkRelease(
      `${rel}/${file}`,
      data,
      body,
      format => existsSync(join(formats, `v${format}.schema.json`)),
    ))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
