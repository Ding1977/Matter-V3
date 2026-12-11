import { isMain } from './lib/cli.ts'
import { runReadmeGate } from './lib/package-gates.ts'
import { h2Sections, hasBullet } from './lib/readme.ts'

const GATE = 'verify-package-readme-limitations'
const LIMITATIONS = 'Known Limitations and Deferred Work'

/** Validate the Known Limitations section. */
export function checkLimitations(file: string, text: string): string[] {
  const sections = h2Sections(text)
  const matches = sections.filter(section => section.title === LIMITATIONS)
  if (matches.length === 0) return [`${file}: missing "## ${LIMITATIONS}"`]
  if (matches.length > 1) return [`${file}: "## ${LIMITATIONS}" must appear exactly once`]
  if (sections.at(-1)?.title !== LIMITATIONS) return [`${file}: "## ${LIMITATIONS}" must be the final H2`]
  if (!hasBullet(matches[0].body)) return [`${file}: Known Limitations needs at least one "- " bullet`]
  return []
}

/** Run the gate. */
export function run(): never {
  return runReadmeGate(GATE, checkLimitations)
}

if (isMain(import.meta.url)) run()
