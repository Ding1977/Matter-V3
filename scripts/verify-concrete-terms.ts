import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './lib/cli.ts'
import { root, runTextGate } from './lib/repo-files.ts'

const GATE = 'verify-concrete-terms'
const CONFIG = 'scripts/concrete-terms.json'
const PATTERNS = ['AGENTS.md', 'docs/**/*.md', '.agents/**/*.md', 'scripts/**/*.ts']

/** Find blocked terms in one text, case-insensitively. */
export function findTerms(text: string, terms: string[]): string[] {
  const lowered = text.normalize('NFKC').toLowerCase()
  return terms.filter(term => lowered.includes(term.normalize('NFKC').toLowerCase()))
}

/** Run the gate. */
export function run(): never {
  const configPath = join(root, CONFIG)
  if (!existsSync(configPath)) {
    console.error(`${GATE}: missing ${CONFIG}`)
    process.exit(1)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as { terms?: string[] }
  const terms = config.terms ?? []
  if (terms.length === 0) {
    console.error(`${GATE}: ${CONFIG} must list at least one term`)
    process.exit(1)
  }
  return runTextGate(GATE, PATTERNS, (file, text) => findTerms(text, terms)
    .map(term => `${file}: blocked term ${JSON.stringify(term)}`))
}

if (isMain(import.meta.url)) run()
