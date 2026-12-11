import { readFileSync } from 'node:fs'
import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { sourceFiles, staticImportSpecifiers, type PackageManifest } from './lib/packages.ts'

const GATE = 'verify-optional-dependency-imports'

/** Find optional dependencies imported statically instead of through `import()`. */
export function checkOptionalImports(manifest: PackageManifest, imports: string[]): string[] {
  const optional = Object.keys(manifest.optionalDependencies ?? {})
  const errors: string[] = []
  for (const specifier of imports) {
    const owner = optional.find(name => specifier === name || specifier.startsWith(`${name}/`))
    if (owner !== undefined) errors.push(`optional dependency ${owner} is imported statically; use await import()`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  for (const pkg of packages) {
    const imports = sourceFiles(pkg).flatMap(file => staticImportSpecifiers(readFileSync(file, 'utf8')))
    for (const error of checkOptionalImports(pkg.manifest, imports)) violations.push(`${pkg.rel}: ${error}`)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
