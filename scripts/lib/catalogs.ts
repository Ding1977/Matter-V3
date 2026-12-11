import { runtimeDependencies, type PackageInfo } from './packages.ts'

/** Render the dependency catalog from workspace manifests. */
export function renderDependencyCatalog(packages: PackageInfo[]): string {
  const rows = [...packages]
    .sort((left, right) => (left.manifest.name ?? '').localeCompare(right.manifest.name ?? ''))
    .map(pkg => {
      const optional = new Set(Object.keys(pkg.manifest.optionalDependencies ?? {}))
      const deps = Object.entries(runtimeDependencies(pkg.manifest))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, range]) => `\`${name}\` (\`${range}\`)${optional.has(name) ? ' optional' : ''}`)
      return `| \`${pkg.manifest.name ?? ''}\` | ${deps.length === 0 ? '-' : deps.join('<br>')} |`
    })
  return ['# Dependency catalog', '', '> Generated from package manifests; do not edit.', '', '| Package | Runtime dependencies |', '|---|---|', ...rows, ''].join('\n')
}

/** Stable Mermaid node id for one package. */
export function nodeId(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, '_')
}

/** Render the workspace module graph from manifests. */
export function renderModuleGraph(packages: PackageInfo[]): string {
  const names = new Set(packages.map(pkg => pkg.manifest.name ?? '').filter(Boolean))
  const lines = ['# Module graph', '', '> Generated from package manifests; do not edit.', '', '```mermaid', 'graph LR']
  for (const pkg of [...packages].sort((left, right) => (left.manifest.name ?? '').localeCompare(right.manifest.name ?? ''))) {
    const name = pkg.manifest.name ?? ''
    lines.push(`  ${nodeId(name)}["${name}"]`)
  }
  for (const pkg of packages) {
    for (const dependency of Object.keys(runtimeDependencies(pkg.manifest))) {
      if (names.has(dependency)) lines.push(`  ${nodeId(pkg.manifest.name ?? '')} --> ${nodeId(dependency)}`)
    }
  }
  lines.push('```', '')
  return lines.join('\n')
}

/** Compare an expected catalog with the checked-in file. */
export function compareCatalog(file: string, expected: string, actual: string | null): string[] {
  if (actual === null) return [`${file}: missing generated catalog; run the generator with --write`]
  if (actual.replace(/\s+$/, '') !== expected.replace(/\s+$/, '')) {
    return [`${file}: stale generated catalog; run the generator with --write`]
  }
  return []
}
