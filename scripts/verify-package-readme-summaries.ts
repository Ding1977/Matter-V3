import { isMain } from './lib/cli.ts'
import { runReadmeGate } from './lib/package-gates.ts'
import { h2Sections } from './lib/readme.ts'
import { countUnits } from './verify-doc-budgets.ts'

const GATE = 'verify-package-readme-summaries'
const MAX_UNITS = 100

/** Validate a package README's Summary section. */
export function checkSummary(file: string, text: string): string[] {
  const section = h2Sections(text).find(item => item.title === 'Summary')
  if (section === undefined) return [`${file}: missing "## Summary"`]
  const units = countUnits(section.body)
  if (units === 0) return [`${file}: Summary is empty`]
  if (units > MAX_UNITS) return [`${file}: Summary ${units} units > ${MAX_UNITS}`]
  return []
}

/** Run the gate. */
export function run(): never {
  return runReadmeGate(GATE, checkSummary)
}

if (isMain(import.meta.url)) run()
