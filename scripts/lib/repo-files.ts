import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { report } from './cli.ts'

/** Repository root, derived from this file's location. */
export const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))

const ALWAYS_EXCLUDED = new Set(['.git', 'node_modules', 'coverage', '.playwright-mcp', 'dist'])

/**
 * Repository-relative directories holding local scratch copies, not the source
 * tree. `.agents/worktrees` is git-ignored (see docs/cookbook/worktree-workflow.md)
 * and each linked worktree carries its own stale copy of docs and package
 * sources, so scanning it reports defects that do not exist in this checkout.
 */
const EXCLUDED_PATHS = new Set(['.agents/worktrees'])

/** Convert a repository-relative glob to a regular expression. */
export function globToRegExp(pattern: string): RegExp {
  let out = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        i += 1
        if (pattern[i + 1] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      out += '[^/]'
      continue
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${out}$`)
}

/** Whether a repository-relative path matches a glob. */
export function matchGlob(path: string, pattern: string): boolean {
  return globToRegExp(pattern).test(path)
}

/** Walk a directory, returning repository-relative file paths. */
function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (ALWAYS_EXCLUDED.has(entry)) continue
    const abs = join(dir, entry)
    const rel = relative(root, abs).split(sep).join('/')
    if (EXCLUDED_PATHS.has(rel)) continue
    const stat = statSync(abs)
    if (stat.isDirectory()) {
      walk(abs, out)
    } else if (stat.isFile()) {
      out.push(relative(root, abs).split(sep).join('/'))
    }
  }
}

/** Resolve glob patterns to unique, sorted repository-relative file paths. */
export function uniqueRepoFiles(patterns: string[]): string[] {
  const files = new Set<string>()
  const globbed = patterns.filter(pattern => /[*?]/.test(pattern))
  const exact = patterns.filter(pattern => !/[*?]/.test(pattern))

  for (const pattern of exact) {
    if (existsSync(join(root, pattern))) files.add(pattern)
  }

  if (globbed.length > 0) {
    const all: string[] = []
    walk(root, all)
    for (const path of all) {
      if (globbed.some(pattern => matchGlob(path, pattern))) files.add(path)
    }
  }

  return [...files].sort()
}

/** Fail when a gate's corpus is empty or narrowed to nothing. */
export function requireFiles(files: string[], gate: string, patterns: string[]): string[] {
  if (files.length === 0) {
    console.error(`${gate}: no files matched ${JSON.stringify(patterns)}`)
    process.exit(1)
  }
  return files
}

/** Convert an absolute path to a repository-relative path. */
export function toRepoPath(path: string): string {
  return relative(root, path).split(sep).join('/')
}

/** Whether a path belongs to the frozen Agent Note archive. */
export function isArchivedAgentNote(path: string): boolean {
  return path.startsWith('.agents/notes/archived/')
}

/**
 * Run one text-scanning gate over the configured globs, skipping gate specs and
 * the frozen Agent Note archive.
 */
export function runTextGate(
  gate: string,
  patterns: string[],
  inspect: (file: string, text: string) => string[],
  options: { includeArchived?: boolean } = {},
): never {
  const files = uniqueRepoFiles(patterns)
    .filter(file => !file.endsWith('.spec.ts'))
    .filter(file => options.includeArchived === true || !isArchivedAgentNote(file))
  if (files.length === 0) {
    console.error(`${gate}: no files matched`)
    process.exit(1)
  }
  return report(gate, files.flatMap(file => inspect(file, readFileSync(join(root, file), 'utf8'))))
}
