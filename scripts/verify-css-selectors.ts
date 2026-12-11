import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { collectFiles, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-css-selectors'

/** Extract top-level selector preludes from one stylesheet. */
export function topLevelSelectors(css: string): string[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors: string[] = []
  let depth = 0
  let current = ''
  for (const char of withoutComments) {
    if (char === '{') {
      if (depth === 0) selectors.push(current.trim())
      depth += 1
      current = ''
      continue
    }
    if (char === '}') {
      depth = Math.max(0, depth - 1)
      current = ''
      continue
    }
    if (depth === 0) current += char
  }
  return selectors.filter(selector => selector !== '')
}

/** Require every top-level selector to be scoped to a class, id, or attribute. */
export function checkSelectors(css: string): string[] {
  const errors: string[] = []
  for (const selector of topLevelSelectors(css)) {
    if (selector.startsWith('@')) continue
    for (const part of selector.split(',').map(item => item.trim()).filter(Boolean)) {
      if (part === ':root') continue
      if (!/[.#[]/.test(part)) errors.push(`selector ${JSON.stringify(part)} must be scoped to a class, id, or attribute`)
    }
  }
  return errors
}

function stylesheets(pkg: PackageInfo): string[] {
  return collectFiles(join(pkg.dir, 'src'), (_, entry) => entry.endsWith('.css'))
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(stylesheets)
  if (files.length === 0) {
    console.error(`${GATE}: no package stylesheets found; CSS selector lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const file of files) {
    for (const error of checkSelectors(readFileSync(file, 'utf8'))) violations.push(`${file}: ${error}`)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
