import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus, exportsTargets, resolveExportTargets } from './lib/package-gates.ts'
import { importSpecifiers, isBuiltin, sourceFiles, type PackageInfo } from './lib/packages.ts'
import { workspaceOwner } from './verify-package-dependencies.ts'

const GATE = 'verify-runtime-closure'

/** Resolve a relative import to an existing source file. */
export function resolveRelative(
  from: string,
  specifier: string,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const base = resolve(dirname(from), specifier)
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (exists(candidate)) return candidate
  }
  return null
}

/** Check that every import resolves inside its owner or a declared export. */
export function checkRuntimeClosure(
  pkg: PackageInfo,
  all: PackageInfo[],
  files: { path: string; text: string }[],
  exists: (path: string) => boolean = existsSync,
): string[] {
  const errors: string[] = []
  const names = all.map(item => item.manifest.name ?? '').filter(Boolean)
  const byName = new Map(all.map(item => [item.manifest.name ?? '', item]))

  for (const target of exportsTargets(pkg.manifest.exports)) {
    if (target.startsWith('./src/') && !exists(join(pkg.dir, target))) {
      errors.push(`export target ${target} does not exist`)
    }
  }

  for (const file of files) {
    for (const specifier of importSpecifiers(file.text)) {
      if (isBuiltin(specifier)) continue
      if (specifier.startsWith('.')) {
        if (resolveRelative(file.path, specifier, exists) === null) {
          errors.push(`${file.path}: relative import ${specifier} does not resolve`)
        }
        continue
      }
      const ownerName = workspaceOwner(specifier, names)
      if (ownerName === null) continue
      const owner = byName.get(ownerName)
      if (owner === undefined) continue
      const subpath = specifier.slice(ownerName.length)
      const targets = resolveExportTargets(owner.manifest.exports, subpath)
      if (targets === null || targets.length === 0) {
        errors.push(`${file.path}: ${specifier} imports an undeclared subpath of ${ownerName}`)
        continue
      }
      for (const target of targets) {
        if (!target.startsWith('./') || !exists(join(owner.dir, target))) {
          errors.push(`${file.path}: ${specifier} resolves to missing export target ${target}`)
        }
      }
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  for (const pkg of packages) {
    const files = sourceFilesWithText(pkg)
    for (const error of checkRuntimeClosure(pkg, packages, files)) violations.push(`${pkg.rel}: ${error}`)
  }
  return report(GATE, violations)
}

function sourceFilesWithText(pkg: PackageInfo): { path: string; text: string }[] {
  return sourceFiles(pkg).map(path => ({ path, text: readFileSync(path, 'utf8') }))
}

if (isMain(import.meta.url)) run()
