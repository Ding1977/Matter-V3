import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/** Subset of a workspace package manifest used by the package gates. */
export interface PackageManifest {
  name?: string
  version?: string
  license?: string
  type?: string
  private?: boolean
  exports?: unknown
  files?: unknown
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  dsh?: { client?: { entry?: string }; plugin?: boolean }
  main?: string
  bin?: string | Record<string, string>
  scripts?: Record<string, string>
  engines?: { node?: string }
  packageManager?: string
  repository?: string | { type?: string; url?: string }
  publishConfig?: { access?: string }
  keywords?: string[]
}

/** One discovered workspace package. */
export interface PackageInfo {
  /** Absolute package directory. */
  dir: string
  /** Repository-relative package directory. */
  rel: string
  manifest: PackageManifest
}

/** Read and parse a package manifest. */
export function readManifest(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

/** Discover packages directly under a root, or one group level below it. */
export function discoverPackages(rootDir: string): PackageInfo[] {
  if (!existsSync(rootDir)) return []
  const packages: PackageInfo[] = []
  for (const entry of readdirSync(rootDir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue
    const dir = join(rootDir, entry)
    if (!statSync(dir).isDirectory()) continue
    const direct = join(dir, 'package.json')
    if (existsSync(direct)) {
      packages.push({ dir, rel: entry, manifest: readManifest(direct) })
      continue
    }
    for (const child of readdirSync(dir)) {
      if (child === 'node_modules' || child.startsWith('.')) continue
      const childDir = join(dir, child)
      const manifest = join(childDir, 'package.json')
      if (statSync(childDir).isDirectory() && existsSync(manifest)) {
        packages.push({ dir: childDir, rel: `${entry}/${child}`, manifest: readManifest(manifest) })
      }
    }
  }
  return packages
}

/** Runtime dependency declarations, including optional and peer dependencies. */
export function runtimeDependencies(manifest: PackageManifest): Record<string, string> {
  return {
    ...manifest.dependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
  }
}

/** Module specifiers imported by one TypeScript source file. */
export function importSpecifiers(text: string): string[] {
  const source = ts.createSourceFile('x.ts', text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text)
      }
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      const expression = node.expression
      if (ts.isIdentifier(expression) && expression.text === 'require') specifiers.push(node.arguments[0].text)
      if (expression.kind === ts.SyntaxKind.ImportKeyword) specifiers.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

/** Module specifiers imported statically (not dynamic `import()`). */
export function staticImportSpecifiers(text: string): string[] {
  const source = ts.createSourceFile('x.ts', text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

/** All TypeScript sources below a package's `src` directory. */
export function sourceFiles(pkg: PackageInfo): string[] {
  const src = join(pkg.dir, 'src')
  if (!existsSync(src)) return []
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules') continue
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.(?:ts|tsx|mts|cts)$/.test(entry)) files.push(path)
    }
  }
  walk(src)
  return files
}

/** Whether a specifier is a Node builtin. */
export function isBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:')
}
