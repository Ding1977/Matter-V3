import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-translation-prompt'

/** Placeholders every translation prompt must provide. */
export const REQUIRED_PLACEHOLDERS = ['source_language', 'target_language', 'content'] as const

/** Validate the machine-consumed translation prompt template. */
export function checkPrompt(text: string): string[] {
  const errors: string[] = []
  for (const placeholder of REQUIRED_PLACEHOLDERS) {
    if (!text.includes(`{{${placeholder}}}`)) errors.push(`missing placeholder {{${placeholder}}}`)
  }
  if (/\bTODO\b/.test(text)) errors.push('prompt still contains TODO')
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.TRANSLATION_PROMPT ?? ['docs', 'i18n', 'translation-prompt.md'].join('/')
  const path = join(root, rel)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${rel} absent; translation-prompt lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkPrompt(readFileSync(path, 'utf8')))
}

if (isMain(import.meta.url)) run()
