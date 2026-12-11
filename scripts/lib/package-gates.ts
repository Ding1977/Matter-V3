import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { report } from './cli.ts'
import { root } from './repo-files.ts'
import { discoverPackages, sourceFiles, type PackageInfo } from './packages.ts'

/** A package corpus plus its TypeScript sources. */
export interface PackageCorpus {
  packages: PackageInfo[]
  sources: Map<string, string>
}

/** Resolve the configured package root, or null when it is absent. */
export function packagesRoot(): { abs: string; rel: string } | null {
  const rel = process.env.PACKAGES_ROOT ?? 'packages'
  const abs = join(root, rel)
  return existsSync(abs) ? { abs, rel } : null
}

/**
 * Load the package corpus. Prints an explicit skip and exits 2 when the
 * configured root does not exist, so the scheduler can report a skip rather
 * than a vacuous pass.
 */
export function loadCorpus(gate: string): PackageCorpus {
  const rootDir = packagesRoot()
  if (rootDir === null) {
    console.error(`${gate}: ${process.env.PACKAGES_ROOT ?? 'packages'}/ absent; package gates skipped`)
    process.exit(2)
  }
  const packages = discoverPackages(rootDir.abs)
  if (packages.length === 0) {
    console.error(`${gate}: no packages under ${rootDir.rel}/`)
    process.exit(1)
  }
  const sources = new Map<string, string>()
  for (const pkg of packages) {
    for (const file of sourceFiles(pkg)) sources.set(file, '')
  }
  return { packages, sources }
}

/** Flatten an `exports` field into its leaf target strings. */
export function exportsTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(item => exportsTargets(item))
  if (value !== null && typeof value === 'object') {
    return Object.values(value).flatMap(item => exportsTargets(item))
  }
  return []
}

/** Flatten an `exports` field into its keys. */
export function exportsKeys(value: unknown): string[] {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : []
}

/** Collect `types` condition targets from an `exports` field. */
export function typesTargets(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return []
  const targets: string[] = []
  for (const [key, item] of Object.entries(value)) {
    if (key === 'types') targets.push(...exportsTargets(item))
    else targets.push(...typesTargets(item))
  }
  return targets
}

/** Resolve the export targets for one workspace subpath, or null when undeclared. */
export function resolveExportTargets(exportsField: unknown, subpath: string): string[] | null {
  if (typeof exportsField === 'string') return subpath === '' ? [exportsField] : null
  if (exportsField === null || typeof exportsField !== 'object' || Array.isArray(exportsField)) return null
  const record = exportsField as Record<string, unknown>
  const key = subpath === '' ? '.' : `.${subpath}`
  if (key in record) return exportsTargets(record[key])
  if (subpath !== '' && './*' in record) {
    return exportsTargets(record['./*']).map(target => target.replace('*', subpath.replace(/^\//, '')))
  }
  return null
}

/**
 * Run one package README gate: every package needs a README, and its text is
 * handed to the gate's checker.
 */
export function runReadmeGate(gate: string, check: (file: string, text: string) => string[]): never {
  const { packages } = loadCorpus(gate)
  const violations = packages.flatMap(pkg => {
    const file = join(pkg.dir, 'README.md')
    if (!existsSync(file)) return [`${pkg.rel}: missing README.md`]
    return check(`${pkg.rel}/README.md`, readFileSync(file, 'utf8'))
  })
  return report(gate, violations)
}

/** Recursively collect files under a directory, skipping non-matching directories. */
export function collectFiles(
  dir: string,
  accept: (path: string, name: string) => boolean,
  skipDirectory: (name: string) => boolean = () => false,
): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  const visit = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      if (statSync(path).isDirectory()) {
        if (!skipDirectory(entry)) visit(path)
      } else if (accept(path, entry)) {
        files.push(path)
      }
    }
  }
  visit(dir)
  return files
}
