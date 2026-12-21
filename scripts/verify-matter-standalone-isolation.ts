import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { root as repoRoot } from './lib/repo-files.ts'

const GATE = 'verify-matter-standalone-isolation'

/** Root whose runtime import graph must stay free of DSH and LLM packages. */
const SERVER_SRC = 'packages/api/matter-server/src'

interface WorkspacePackage {
  readonly name: string
  readonly dir: string
  readonly exports: Record<string, unknown>
}

/** Read the workspace package manifests once. */
function workspacePackages(root: string): readonly WorkspacePackage[] {
  const packagesDir = join(root, 'packages')
  if (!existsSync(packagesDir)) return []
  const result: WorkspacePackage[] = []
  for (const group of readdirSync(packagesDir)) {
    const groupPath = join(packagesDir, group)
    if (!statSync(groupPath).isDirectory()) continue
    for (const pkg of readdirSync(groupPath)) {
      const manifestPath = join(groupPath, pkg, 'package.json')
      if (!existsSync(manifestPath)) continue
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; exports?: unknown }
      if (typeof manifest.name !== 'string') continue
      const exports = typeof manifest.exports === 'object' && manifest.exports !== null
        ? manifest.exports as Record<string, unknown>
        : {}
      result.push({ name: manifest.name, dir: join(groupPath, pkg), exports })
    }
  }
  return result
}

/** Collect runtime module specifiers from one TypeScript source. */
export function runtimeImports(file: string, text: string): readonly string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true)
  const result: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const bindings = clause?.namedBindings
      const onlyTypes = clause?.isTypeOnly === true
        || (clause?.name === undefined && bindings !== undefined && ts.isNamedImports(bindings)
          && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly))
      if (!onlyTypes) result.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      const onlyTypes = node.isTypeOnly
        || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause)
          && node.exportClause.elements.length > 0 && node.exportClause.elements.every(element => element.isTypeOnly))
      if (!onlyTypes) result.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1) {
      const argument = node.arguments[0]
      if (argument !== undefined && ts.isStringLiteral(argument)) result.push(argument.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return result
}

/** Resolve an exported target from a workspace package exports map. */
function exportTarget(pack: WorkspacePackage, specifier: string): string | undefined {
  const subpath = specifier === pack.name ? '.' : `.${specifier.slice(pack.name.length)}`
  const entry = pack.exports[subpath]
  if (entry === undefined) return undefined
  if (typeof entry === 'string') return resolve(pack.dir, entry)
  if (typeof entry === 'object' && entry !== null) {
    const record = entry as Record<string, unknown>
    const target = targetStringOf(record)
    return target === undefined ? undefined : resolve(pack.dir, target)
  }
  return undefined
}

/** Pick the `default` or `types` export target from one condition object. */
function targetStringOf(record: Record<string, unknown>): string | undefined {
  if (typeof record['default'] === 'string') return record['default']
  if (typeof record['types'] === 'string') return record['types']
  return undefined
}

/** Resolve a runtime specifier to a repo-relative TypeScript file when it is one. */
function resolveImport(root: string, fromFile: string, specifier: string, packs: readonly WorkspacePackage[]): { readonly kind: 'node' } | { readonly kind: 'file'; readonly file: string } | { readonly kind: 'violation'; readonly reason: string } {
  const direct = fromFile.startsWith(`${SERVER_SRC}/`)
  if (specifier.startsWith('node:')) return { kind: 'node' }
  if (specifier.startsWith('.')) {
    const base = resolve(dirname(join(root, fromFile)), specifier)
    for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return { kind: 'file', file: relative(root, candidate).split(sep).join('/') }
      }
    }
    return { kind: 'violation', reason: `cannot resolve relative import ${specifier}` }
  }
  if (specifier.startsWith('@deepseek-ai/')) return { kind: 'violation', reason: `imports DSH package ${specifier}` }
  if (specifier.startsWith('@matter/')) {
    const matches = packs.filter(pack => specifier === pack.name || specifier.startsWith(`${pack.name}/`))
      .sort((left, right) => right.name.length - left.name.length)
    const pack = matches[0]
    if (pack === undefined) return { kind: 'violation', reason: `unknown Matter package ${specifier}` }
    const target = exportTarget(pack, specifier)
    if (target === undefined) return { kind: 'violation', reason: `package ${pack.name} does not export ${specifier}` }
    if (!existsSync(target)) return { kind: 'violation', reason: `export target for ${specifier} does not exist` }
    return { kind: 'file', file: relative(root, target).split(sep).join('/') }
  }
  if (direct) return { kind: 'violation', reason: `imports non-whitelisted package ${specifier}` }
  return { kind: 'node' }
}

/**
 * Walk the runtime import graph from one root directory and report forbidden imports.
 * @param root - repository root.
 * @returns violations (empty when the graph only reaches Matter and Node builtins).
 */
export function collectIsolationViolations(root: string): string[] {
  const startDir = join(root, SERVER_SRC)
  if (!existsSync(startDir)) return [`${SERVER_SRC} is missing`]
  const packs = workspacePackages(root)
  const visited = new Set<string>()
  const queue: string[] = []
  const listSources = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) listSources(full)
      else if (entry.endsWith('.ts')) queue.push(relative(root, full).split(sep).join('/'))
    }
  }
  listSources(startDir)
  if (queue.length === 0) return [`${SERVER_SRC} contains no TypeScript sources`]
  const violations: string[] = []
  while (queue.length > 0) {
    const file = queue.shift()!
    if (visited.has(file)) continue
    visited.add(file)
    if (file.startsWith('packages/llm/')) {
      violations.push(`${file}: standalone server reaches LLM package ${file}`)
      continue
    }
    if (!file.endsWith('.ts')) continue
    const text = readFileSync(join(root, file), 'utf8')
    for (const specifier of runtimeImports(file, text)) {
      const resolved = resolveImport(root, file, specifier, packs)
      if (resolved.kind === 'violation') {
        violations.push(`${file}: ${resolved.reason}`)
      } else if (resolved.kind === 'file') {
        if (resolved.file.startsWith('packages/llm/')) {
          violations.push(`${file}: imports LLM package path ${resolved.file}`)
        } else if (!visited.has(resolved.file)) {
          queue.push(resolved.file)
        }
      }
    }
  }
  return violations
}

/** Run the gate. */
export function run(): never {
  const violations = collectIsolationViolations(repoRoot)
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
