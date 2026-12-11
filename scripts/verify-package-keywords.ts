import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-keywords'

/** Publishable packages need unique, lowercase keywords. */
export function checkKeywords(pkg: PackageInfo): string[] {
  if (pkg.manifest.private === true) return []
  const keywords = pkg.manifest.keywords
  if (!Array.isArray(keywords) || keywords.length === 0) return [`${pkg.rel}: publishable package needs keywords`]
  const errors: string[] = []
  const seen = new Set<string>()
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(keyword)) {
      errors.push(`${pkg.rel}: keyword ${JSON.stringify(keyword)} must be lowercase kebab-case`)
      continue
    }
    if (seen.has(keyword)) errors.push(`${pkg.rel}: duplicate keyword ${keyword}`)
    seen.add(keyword)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const publishable = packages.filter(pkg => pkg.manifest.private !== true)
  if (publishable.length === 0) {
    console.error(`${GATE}: no publishable packages found; keywords lane skipped`)
    process.exit(2)
  }
  return report(GATE, publishable.flatMap(checkKeywords))
}

if (isMain(import.meta.url)) run()
