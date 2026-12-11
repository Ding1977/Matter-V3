import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-subsystem-pages'
const REQUIRED = ['## 职责', '## 类型定义', '## 语义', '## 已知限制']

/** Validate one subsystem page's required sections. */
export function checkSubsystemPage(file: string, text: string): string[] {
  const errors: string[] = []
  const lines = text.split(/\r?\n/)
  if (!lines.some(line => line.startsWith('# '))) errors.push(`${file}: missing level-1 title`)
  for (const heading of REQUIRED) {
    if (!lines.includes(heading)) errors.push(`${file}: missing ${heading}`)
  }
  return errors
}

/** Every subsystem page must be linked from the index. */
export function checkSubsystemIndex(index: string, pages: string[]): string[] {
  return pages
    .filter(page => !index.includes(`(${page})`))
    .map(page => `${page}: not linked from docs/subsystems/README.md`)
}

/** Run the gate. */
export function run(): never {
  const index = join(root, 'docs', 'subsystems', 'README.md')
  if (!existsSync(index)) {
    console.error(`${GATE}: docs/subsystems/README.md absent; subsystem page lane skipped`)
    process.exit(2)
  }
  const pages = uniqueRepoFiles(['docs/subsystems/*.md']).filter(file => !file.endsWith('/README.md'))
  if (pages.length === 0) {
    console.error(`${GATE}: no subsystem pages found; subsystem page lane skipped`)
    process.exit(2)
  }
  const indexText = readFileSync(index, 'utf8')
  const violations: string[] = []
  for (const page of pages) {
    const name = page.split('/').at(-1) ?? page
    violations.push(...checkSubsystemPage(page, readFileSync(join(root, page), 'utf8')))
    violations.push(...checkSubsystemIndex(indexText, [name]))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
