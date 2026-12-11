import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-duplication'
const DEFAULT_MIN_TOKENS = 60
const MAX_REPORTS = 20

/** Duplication lane configuration. */
export interface DuplicationConfig {
  /** Minimum number of normalized tokens that must match. */
  minTokens?: number
  /** Minimum number of distinct source lines a clone must span. */
  minLines?: number
  /** Repository path fragments excluded from the scan. */
  ignore?: string[]
}

/** One source file's normalized tokens and their 1-based line numbers. */
export interface TokenFile {
  file: string
  tokens: string[]
  lines: number[]
}

/** Load the duplication manifest, falling back to documented defaults. */
export function loadConfig(): DuplicationConfig {
  const path = join(root, 'scripts', 'duplication.manifest.json')
  if (!existsSync(path)) return { minTokens: DEFAULT_MIN_TOKENS, ignore: [] }
  return JSON.parse(readFileSync(path, 'utf8')) as DuplicationConfig
}

/** Normalize source into tokens plus line numbers, collapsing literals. */
export function tokenize(source: string): { tokens: string[]; lines: number[] } {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
  const tokens: string[] = []
  const lines: number[] = []
  const pattern = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][A-Za-z0-9_$]*|[^\sA-Za-z0-9_$]/g
  for (let match = pattern.exec(stripped); match !== null; match = pattern.exec(stripped)) {
    tokens.push(match[0])
    lines.push(stripped.slice(0, match.index).split('\n').length)
  }
  return { tokens, lines }
}

/** Find clone pairs whose token windows overlap the configured minimum. */
export function findClones(files: TokenFile[], minTokens: number, minLines = 6): string[] {
  const window = Math.max(1, minTokens)
  const buckets = new Map<string, { file: string; token: number; line: number }[]>()
  for (const entry of files) {
    for (let index = 0; index + window <= entry.tokens.length; index += 1) {
      if (new Set(entry.lines.slice(index, index + window)).size < minLines) continue
      const key = entry.tokens.slice(index, index + window).join(' ')
      const list = buckets.get(key)
      const occurrence = { file: entry.file, token: index, line: entry.lines[index] }
      if (list === undefined) buckets.set(key, [occurrence])
      else list.push(occurrence)
    }
  }
  const reported = new Set<string>()
  const violations: string[] = []
  for (const occurrences of buckets.values()) {
    if (occurrences.length < 2) continue
    const first = occurrences[0]
    for (const second of occurrences.slice(1)) {
      const sameFile = second.file === first.file
      if (sameFile && Math.abs(second.token - first.token) < window) continue
      const delta = sameFile ? `self:${second.token - first.token}` : 'cross'
      const pairKey = `${first.file}|${second.file}|${delta}`
      if (reported.has(pairKey)) continue
      reported.add(pairKey)
      violations.push(`${first.file}:${first.line} duplicates ${second.file}:${second.line} (${window} tokens)`)
      if (violations.length >= MAX_REPORTS) return violations
    }
  }
  return violations
}

/** Run the gate. */
export function run(): never {
  const config = loadConfig()
  const minTokens = config.minTokens ?? DEFAULT_MIN_TOKENS
  const minLines = config.minLines ?? 6
  const ignore = config.ignore ?? []
  const files = uniqueRepoFiles(['scripts/**/*.ts'])
    .filter(file => !file.endsWith('.spec.ts'))
    .filter(file => !file.includes('/__fixtures__/'))
    .filter(file => !ignore.some(fragment => file.includes(fragment)))
    .filter(file => extname(file) === '.ts')
  if (files.length === 0) {
    console.error(`${GATE}: no source files matched; duplication lane skipped`)
    process.exit(2)
  }
  const corpus = files.map(file => ({ file, ...tokenize(readFileSync(join(root, file), 'utf8')) }))
  return report(GATE, findClones(corpus, minTokens, minLines))
}

if (isMain(import.meta.url)) run()
