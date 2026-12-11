import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { collectFiles, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-theme-attributes'

/** Find hardcoded theme attributes in one source text. */
export function findThemeAttributes(text: string): string[] {
  return [...text.matchAll(/data-theme\s*[=\]]/g)].map(match => match[0])
}

function styleSources(pkg: PackageInfo): string[] {
  return collectFiles(join(pkg.dir, 'src'), (_, entry) => /\.(?:ts|tsx|css)$/.test(entry))
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const files = packages.flatMap(styleSources)
  if (files.length === 0) {
    console.error(`${GATE}: no package sources found; theme attribute lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const file of files) {
    for (const match of findThemeAttributes(readFileSync(file, 'utf8'))) {
      violations.push(`${file}: ${match}; theme attributes belong to the shell`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
