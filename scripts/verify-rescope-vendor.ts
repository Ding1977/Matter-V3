import { existsSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { collectFiles } from './lib/package-gates.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-rescope-vendor'

/** Upstream package names that must not survive the vendor rescope. */
const UPSTREAM = [
  /(['"`])(?:@cordisjs\/[^'"`\s]+|@satorijs\/[^'"`\s]+|cosmokit|schemastery|cordis)\1/g,
  /^\s*name:\s+(?:@cordisjs\/[^\s#]+|@satorijs\/[^\s#]+|cosmokit|schemastery|cordis)\s*$/gm,
]

/** Find quoted or YAML-scalar upstream names left in one vendored file. */
export function findUpstreamResidue(file: string, text: string): string[] {
  const hits = new Set<string>()
  for (const pattern of UPSTREAM) {
    for (const match of text.matchAll(pattern)) hits.add(match[0])
  }
  return [...hits].map(hit => `${file}: upstream name ${hit} was not rescoped`)
}

/** A vendored package manifest must publish under the scoped name. */
export function checkVendorPackageName(file: string, name: unknown): string[] {
  if (typeof name !== 'string' || !/^@deepseek-ai\/[a-z0-9-]+$/.test(name)) {
    return [`${file}: vendored package name ${JSON.stringify(name)} must be scoped @deepseek-ai/*`]
  }
  return []
}

/** Scanner text files in a vendor tree, skipping tables that intentionally list upstream names. */
function isScannable(path: string): boolean {
  const name = basename(path)
  if (name === 'README.md') return false
  return ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md'].includes(extname(name))
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.VENDOR_ROOT ?? 'vendor'
  const dir = join(root, rel)
  if (!existsSync(dir)) {
    console.error(`${GATE}: ${rel}/ absent; vendor rescope lane skipped`)
    process.exit(2)
  }
  const files = collectFiles(dir, (path, name) => isScannable(path) || name === 'package.json')
  if (files.length === 0) {
    console.error(`${GATE}: no files under ${rel}/; vendor rescope lane skipped`)
    process.exit(2)
  }
  const violations: string[] = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (basename(file) === 'package.json') {
      const manifest = JSON.parse(text) as { name?: unknown }
      violations.push(...checkVendorPackageName(file, manifest.name))
      continue
    }
    violations.push(...findUpstreamResidue(file, text))
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
