import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-no-secrets'

/** One content rule: a stable label and the pattern that proves a leak. */
interface ContentRule {
  readonly id: string
  readonly pattern: RegExp
}

/** Credential shapes that never belong in a committed file. */
const CONTENT_RULES: readonly ContentRule[] = [
  { id: 'private key block', pattern: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/ },
  { id: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { id: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'Stripe secret key', pattern: /\bsk_live_[0-9A-Za-z]{16,}\b/ },
  { id: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
]

/** Files that store credentials and must stay untracked. */
const FORBIDDEN_FILES: readonly { readonly id: string; readonly test: (name: string) => boolean }[] = [
  { id: 'environment file', test: name => name === '.env' || /^\.env\.(?!example$|sample$|template$)[a-z0-9._-]+$/.test(name) },
  { id: 'credential file', test: name => name === 'auth.json' || /^\.?credentials\.(?:json|ya?ml)$/.test(name) },
  { id: 'private key file', test: name => /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|identity)$/.test(name) },
]

/** File name of a repository-relative path. */
function baseName(path: string): string {
  return path.split('/').at(-1)?.toLowerCase() ?? path.toLowerCase()
}

/**
 * Report a tracked path that stores credentials.
 * @param path - repository-relative path.
 * @returns one violation, or an empty list.
 */
export function checkPath(path: string): string[] {
  const name = baseName(path)
  for (const rule of FORBIDDEN_FILES) {
    if (rule.test(name)) return [`${path}: tracked ${rule.id}; credentials are supplied at runtime`]
  }
  return []
}

/**
 * Report credential shapes inside one file's text.
 * @param path - repository-relative path used in the message.
 * @param text - decoded file contents.
 * @returns one violation per matching line and rule.
 */
export function checkText(path: string, text: string): string[] {
  const violations: string[] = []
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    for (const rule of CONTENT_RULES) {
      if (rule.pattern.test(line)) violations.push(`${path}:${index + 1}: ${rule.id} committed`)
    }
  }
  return violations
}

/** Run the gate over the tracked tree. */
export function run(): never {
  const listed = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  const violations: string[] = []
  for (const file of listed.split('\0')) {
    if (file === '') continue
    violations.push(...checkPath(file))
    let buffer: Buffer
    try {
      buffer = readFileSync(join(root, file))
    } catch {
      continue
    }
    if (buffer.includes(0)) continue
    violations.push(...checkText(file, buffer.toString('utf8')))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
