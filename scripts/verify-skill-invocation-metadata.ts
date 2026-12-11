import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { readFrontmatter } from './lib/frontmatter.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-skill-invocation-metadata'
const PATTERNS = ['.agents/skills/*/SKILL.md']

/** Validate one skill's invocation metadata. */
export function checkSkill(file: string, text: string): string[] {
  const errors: string[] = []
  const directory = file.split('/').at(-2) ?? ''
  const { data } = readFrontmatter(text)
  if (typeof data.name !== 'string' || data.name === '') {
    errors.push(`${file}: missing "name"`)
  } else if (data.name !== directory) {
    errors.push(`${file}: name ${JSON.stringify(data.name)} does not match directory ${JSON.stringify(directory)}`)
  }
  if (typeof data.description !== 'string' || data.description.trim() === '') {
    errors.push(`${file}: missing "description"`)
  } else if (/[。.!?]$/.test(data.description.trim()) === false) {
    // Descriptions are sentences; a missing terminator usually means truncation.
    errors.push(`${file}: description must end with punctuation`)
  }
  for (const key of ['disable-model-invocation', 'user-invocable']) {
    if (key in data && typeof data[key] !== 'boolean') errors.push(`${file}: ${key} must be a boolean`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const files = uniqueRepoFiles(PATTERNS)
  if (files.length === 0) {
    console.error(`${GATE}: no skills found`)
    process.exit(1)
  }
  const violations = files.flatMap(file => checkSkill(file, readFileSync(join(root, file), 'utf8')))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
