import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { countUnits } from './verify-doc-budgets.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-upgrade-guides'
const MAX_UNITS = 500

/** Validate one upgrade guide's path-independent structure. */
export function checkGuide(file: string, text: string): string[] {
  const errors: string[] = []
  const lines = text.split(/\r?\n/)
  if (!lines[0]?.startsWith('# ')) errors.push(`${file}: first line must be a level-1 title`)
  const change = lines.indexOf('## Change')
  const migration = lines.indexOf('## Migration')
  if (change === -1) errors.push(`${file}: missing "## Change"`)
  if (migration === -1) errors.push(`${file}: missing "## Migration"`)
  if (change !== -1 && migration !== -1 && change > migration) errors.push(`${file}: "## Change" must precede "## Migration"`)
  const units = countUnits(text)
  if (units > MAX_UNITS) errors.push(`${file}: ${units} units > ${MAX_UNITS}`)
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.UPGRADE_GUIDE_ROOT ?? 'docs/upgrade-guide'
  const base = join(root, rel)
  if (!existsSync(base)) {
    console.error(`${GATE}: ${rel}/ absent; upgrade-guide lane skipped`)
    process.exit(2)
  }
  const files = uniqueRepoFiles([`${rel}/**/guide.md`])
  if (files.length === 0) {
    console.error(`${GATE}: no upgrade guides under ${rel}/`)
    process.exit(2)
  }
  const violations = files.flatMap(file => {
    const match = /^(.+\/)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\/[a-z0-9]+(?:-[a-z0-9]+)*\/guide\.md$/.exec(file)
    const errors = match === null ? [`${file}: path must be <root>/v<semver>/<kebab-item>/guide.md`] : []
    return [...errors, ...checkGuide(file, readFileSync(join(root, file), 'utf8'))]
  })
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
