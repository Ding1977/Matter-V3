import { isMain, report } from './lib/cli.ts'
import { loadCorpus } from './lib/package-gates.ts'
import { runtimeDependencies, type PackageInfo } from './lib/packages.ts'

const GATE = 'constraints'

/** Validate workspace-wide package constraints. */
export function checkConstraints(packages: PackageInfo[]): string[] {
  const errors: string[] = []
  const names = new Map<string, string>()
  for (const pkg of packages) {
    const name = pkg.manifest.name
    if (name === undefined || name === '') {
      errors.push(`${pkg.rel}: missing name`)
      continue
    }
    if (names.has(name)) errors.push(`${pkg.rel}: duplicate package name ${name}`)
    names.set(name, pkg.rel)
  }

  const graph = new Map<string, string[]>()
  for (const pkg of packages) {
    const name = pkg.manifest.name
    if (name === undefined) continue
    const edges: string[] = []
    for (const dependency of Object.keys(runtimeDependencies(pkg.manifest))) {
      if (dependency === name) errors.push(`${pkg.rel}: depends on itself`)
      if (names.has(dependency)) edges.push(dependency)
    }
    graph.set(name, edges)
  }

  const visiting = new Set<string>()
  const done = new Set<string>()
  const visit = (name: string, trail: string[]): void => {
    if (visiting.has(name)) {
      errors.push(`dependency cycle: ${[...trail, name].join(' -> ')}`)
      return
    }
    if (done.has(name)) return
    visiting.add(name)
    for (const next of graph.get(name) ?? []) visit(next, [...trail, name])
    visiting.delete(name)
    done.add(name)
  }
  for (const name of graph.keys()) visit(name, [])
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  return report(GATE, checkConstraints(packages))
}

if (isMain(import.meta.url)) run()
