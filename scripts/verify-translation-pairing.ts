import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-translation-pairing'
const PATTERNS = ['*.zh.md', 'docs/**/*.zh.md', '.agents/**/*.zh.md', 'scripts/**/*.zh.md']

/** Compare the structural invariants of one `foo.md` / `foo.zh.md` pair. */
export function checkPair(base: string, zh: string): string[] {
  const errors: string[] = []
  const baseLines = base.replace(/\r?\n$/, '').split(/\r?\n/)
  const zhLines = zh.replace(/\r?\n$/, '').split(/\r?\n/)
  if (baseLines.length !== zhLines.length) {
    errors.push(`line count differs: ${baseLines.length} vs ${zhLines.length}`)
  }
  const headings = (text: string): string => text.split(/\r?\n/)
    .filter(line => /^#{1,6} /.test(line))
    .map(line => line.split(' ')[0])
    .join(',')
  if (headings(base) !== headings(zh)) errors.push('heading structure differs')
  const fences = (text: string): number => (text.match(/^```/gm) ?? []).length
  if (fences(base) !== fences(zh)) errors.push('fenced block count differs')
  return errors
}

/** Run the gate. */
export function run(): never {
  const docs = uniqueRepoFiles(['*.md', 'docs/**/*.md', '.agents/**/*.md', 'scripts/**/*.md'])
  if (docs.length === 0) {
    console.error(`${GATE}: no Markdown found`)
    process.exit(1)
  }
  const pairs = uniqueRepoFiles(PATTERNS)
  console.log(`${GATE}: ${pairs.length} pair(s)`)
  const violations: string[] = []
  for (const zh of pairs) {
    const base = zh.slice(0, -'.zh.md'.length) + '.md'
    const sidecar = zh.slice(0, -'.zh.md'.length) + '.i18n.yaml'
    if (!existsSync(join(root, base))) violations.push(`${zh}: missing base ${base}`)
    if (!existsSync(join(root, sidecar))) violations.push(`${zh}: missing sidecar ${sidecar}`)
    if (existsSync(join(root, base))) {
      for (const error of checkPair(readFileSync(join(root, base), 'utf8'), readFileSync(join(root, zh), 'utf8'))) {
        violations.push(`${zh}: ${error}`)
      }
    }
  }
  if (pairs.length === 0) console.log(`${GATE}: 0 pairs`)
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
