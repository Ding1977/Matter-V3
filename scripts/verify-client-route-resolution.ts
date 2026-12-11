import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import ts from 'typescript'
import { isMain, report } from './lib/cli.ts'
import { parseTypeScript } from './lib/ast.ts'
import { collectFiles, loadCorpus } from './lib/package-gates.ts'
import type { PackageInfo } from './lib/packages.ts'

const GATE = 'verify-client-route-resolution'

/** One declared client route. */
export interface ClientRoute {
  id?: unknown
  path?: unknown
  component?: unknown
}

/** Validate route ids, paths, and component resolution. */
export function checkRoutes(routes: ClientRoute[], resolveFrom: (component: string) => boolean): string[] {
  const errors: string[] = []
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const route of routes) {
    const id = typeof route.id === 'string' ? route.id : ''
    const path = typeof route.path === 'string' ? route.path : ''
    const component = typeof route.component === 'string' ? route.component : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) errors.push(`route id ${JSON.stringify(route.id)} must be kebab-case`)
    if (!path.startsWith('/')) errors.push(`route ${id}: path must start with "/"`)
    if (ids.has(id)) errors.push(`route ${id}: duplicate id`)
    if (paths.has(path)) errors.push(`route ${id}: duplicate path ${path}`)
    ids.add(id)
    paths.add(path)
    if (!component.startsWith('./') || component.includes('..')) {
      errors.push(`route ${id}: component must stay inside the route directory`)
    } else if (!resolveFrom(component)) {
      errors.push(`route ${id}: component ${component} does not exist`)
    }
  }
  return errors
}

/** Extract a TS route table declared as an exported `routes` array. */
export function extractTsRoutes(file: string, text: string): { routes: ClientRoute[]; errors: string[] } {
  const source = parseTypeScript(file, text)
  const errors: string[] = []
  let routes: ClientRoute[] | null = null
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const exported = ts.canHaveModifiers(statement)
      && ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    if (!exported) continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'routes') continue
      if (declaration.initializer === undefined || !ts.isArrayLiteralExpression(declaration.initializer)) {
        errors.push(`${file}: routes must be an array literal`)
        continue
      }
      routes = []
      for (const element of declaration.initializer.elements) {
        if (!ts.isObjectLiteralExpression(element)) {
          errors.push(`${file}: each route must be an object literal`)
          continue
        }
        const route: ClientRoute = {}
        for (const property of element.properties) {
          if (ts.isShorthandPropertyAssignment(property) && ['id', 'path', 'component'].includes(property.name.text)) {
            errors.push(`${file}: route.${property.name.text} must be a string literal`)
            continue
          }
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue
          const key = property.name.text
          if (!['id', 'path', 'component'].includes(key)) continue
          if (!ts.isStringLiteral(property.initializer)) {
            errors.push(`${file}: route.${key} must be a string literal`)
            continue
          }
          route[key as keyof ClientRoute] = property.initializer.text
        }
        routes.push(route)
      }
    }
  }
  if (routes === null && errors.length === 0) errors.push(`${file}: missing exported routes array`)
  return { routes: routes ?? [], errors }
}

function routeFiles(pkg: PackageInfo): string[] {
  return collectFiles(join(pkg.dir, 'src', 'client'), (_, entry) => entry === 'routes.json' || entry === 'routes.ts')
}

/** Detect duplicate route ids or paths across the files of one package. */
export function checkCrossFileRoutes(entries: { file: string; route: ClientRoute }[]): string[] {
  const errors: string[] = []
  const ids = new Map<string, string>()
  const paths = new Map<string, string>()
  for (const { file, route } of entries) {
    const id = typeof route.id === 'string' ? route.id : ''
    const path = typeof route.path === 'string' ? route.path : ''
    if (ids.has(id)) errors.push(`route id ${id} is duplicated across ${ids.get(id)} and ${file}`)
    else ids.set(id, file)
    if (paths.has(path)) errors.push(`route path ${path} is duplicated across ${paths.get(path)} and ${file}`)
    else paths.set(path, file)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const { packages } = loadCorpus(GATE)
  const violations: string[] = []
  let routeFileCount = 0
  for (const pkg of packages) {
    const files = routeFiles(pkg)
    if (files.length === 0) continue
    routeFileCount += files.length
    const all: { file: string; route: ClientRoute }[] = []
    for (const file of files) {
      const base = dirname(file)
      if (extname(file) === '.json') {
        const routes = JSON.parse(readFileSync(file, 'utf8')) as ClientRoute[]
        if (!Array.isArray(routes)) {
          violations.push(`${file}: routes.json must contain an array`)
          continue
        }
        violations.push(...checkRoutes(routes, component => existsSync(resolve(base, component))))
        for (const route of routes) all.push({ file, route })
        continue
      }
      const extracted = extractTsRoutes(file, readFileSync(file, 'utf8'))
      violations.push(...extracted.errors)
      if (extracted.routes.length > 0) {
        violations.push(...checkRoutes(extracted.routes, component => existsSync(resolve(base, component))))
        for (const route of extracted.routes) all.push({ file, route })
      }
    }
    violations.push(...checkCrossFileRoutes(all))
  }
  if (routeFileCount === 0) {
    console.error(`${GATE}: no client routes found; route-resolution lane skipped`)
    process.exit(2)
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
