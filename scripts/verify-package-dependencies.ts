import { readFileSync } from 'node:fs'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { importSpecifiers, isBuiltin, runtimeDependencies, sourceFiles, type PackageInfo } from './lib/packages.ts'

const GATE = 'verify-package-dependencies'

/** Find the owning workspace package for a specifier. */
export function workspaceOwner(specifier: string, names: string[]): string | null {
  const sorted = [...names].sort((left, right) => right.length - left.length)
  return sorted.find(name => specifier === name || specifier.startsWith(`${name}/`)) ?? null
}

/** Package name part of a bare module specifier, without its subpath. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0] ?? specifier
}

/** Validate declared dependencies against imports. */
export function checkDependencies(
  pkg: PackageInfo,
  all: PackageInfo[],
  imports: string[],
): string[] {
  const errors: string[] = []
  const declared = runtimeDependencies(pkg.manifest)
  const names = all.map(item => item.manifest.name ?? '').filter(Boolean)
  const usedWorkspace = new Set<string>()
  const devDependencies = pkg.manifest.devDependencies ?? {}

  for (const specifier of imports) {
    if (specifier.startsWith('.') || isBuiltin(specifier)) continue
    const owner = workspaceOwner(specifier, names)
    if (owner !== null) {
      usedWorkspace.add(owner)
      if (!(owner in declared) && !(owner in devDependencies)) errors.push(`uses workspace package ${owner} without declaring it`)
      continue
    }
    const packageName = packageNameOf(specifier)
    if (!(specifier in declared) && !(packageName in declared)
      && !(specifier in devDependencies) && !(packageName in devDependencies)) {
      errors.push(`imports ${specifier} without declaring it`)
    }
  }

  for (const [name, range] of Object.entries(declared)) {
    if (range.startsWith('workspace:') && !usedWorkspace.has(name)) {
      errors.push(`declares workspace dependency ${name} but never imports it`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  for (const pkg of packages) {
    const imports = sourceFiles(pkg).flatMap(file => importSpecifiers(readFileSync(file, 'utf8')))
    for (const error of checkDependencies(pkg, packages, imports)) violations.push(`${pkg.rel}: ${error}`)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
