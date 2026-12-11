import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { report } from './cli.ts'
import { root, uniqueRepoFiles } from './repo-files.ts'

/** Parse one TypeScript source file with parent pointers. */
export function parseTypeScript(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
}

/** One-based source line for a node. */
export function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

/** Visit every node of a tree, parents before children. */
export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

/** Whether a node sits inside a function-like boundary. */
export function isInsideFunction(node: ts.Node): boolean {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return true
  }
  return false
}

/** Run one AST gate over the configured TypeScript globs. */
export function runAstGate(gate: string, patterns: string[], find: (file: string, text: string) => string[]): never {
  const files = uniqueRepoFiles(patterns).filter(file => !file.endsWith('.d.ts'))
  if (files.length === 0) {
    console.error(`${gate}: no TypeScript files found`)
    process.exit(1)
  }
  return report(gate, files.flatMap(file => find(file, readFileSync(join(root, file), 'utf8'))))
}
