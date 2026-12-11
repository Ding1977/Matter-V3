import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-doc-budgets'
const MANIFEST = 'scripts/doc-budgets.manifest.json'

/**
 * Count budget units: one per CJK character plus one per non-CJK whitespace
 * token. DSH uses `wc -w`; Chinese prose has no inter-word spaces, so counting
 * CJK code points keeps the ceiling meaningful instead of accepting a whole
 * Chinese document as a single word.
 */
export function countUnits(text: string): number {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0
  const rest = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ')
  return cjk + rest.split(/\s+/).filter(Boolean).length
}

/** Evaluate a budget manifest against a file reader. */
export function evaluateBudgets(
  manifest: Record<string, number>,
  read: (path: string) => string | null,
): { rows: string[]; violations: string[] } {
  const rows: string[] = []
  const violations: string[] = []
  for (const [path, ceiling] of Object.entries(manifest)) {
    if (!Number.isInteger(ceiling) || ceiling <= 0) {
      violations.push(`${path}: ceiling must be a positive integer, got ${String(ceiling)}`)
      continue
    }
    const text = read(path)
    if (text === null) {
      rows.push(`MISS  ${'—'.padStart(6)} / ${String(ceiling).padEnd(6)} ${path}`)
      violations.push(`${path}: missing budgeted file`)
      continue
    }
    const count = countUnits(text)
    rows.push(`${count > ceiling ? 'OVER' : 'OK  '}  ${String(count).padStart(6)} / ${String(ceiling).padEnd(6)} ${path}`)
    if (count > ceiling) violations.push(`${path}: ${count} > ${ceiling}`)
  }
  return { rows, violations }
}

/** Run the gate against the repository. */
export function run(): never {
  const manifestPath = join(root, MANIFEST)
  if (!existsSync(manifestPath)) {
    console.error(`${GATE}: missing ${MANIFEST}`)
    process.exit(1)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, number>
  const { rows, violations } = evaluateBudgets(manifest, path => {
    const abs = join(root, path)
    return existsSync(abs) ? readFileSync(abs, 'utf8') : null
  })
  if (process.argv.includes('--list')) {
    for (const row of rows) console.log(row)
    process.exit(violations.length === 0 ? 0 : 1)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
