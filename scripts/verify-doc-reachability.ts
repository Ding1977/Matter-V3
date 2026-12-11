import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { extractLinks } from './verify-md-links.ts'
import { root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-doc-reachability'
const ROOTS = ['AGENTS.md', 'docs/AGENTS.md']
const PATTERNS = ['docs/**/*.md']

/** Resolve a Markdown link to a repository-relative Markdown path, if local. */
export function resolveDocLink(from: string, url: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url) || url.startsWith('#')) return null
  const beforeHash = url.split('#')[0].split('?')[0]
  if (beforeHash === '' || !beforeHash.endsWith('.md')) return null
  const target = resolve(root, dirname(from), decodeSafe(beforeHash))
  const repo = target.startsWith(root) ? target.slice(root.length + 1) : null
  return repo
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Build the reachable documentation set from the declared roots. */
export function reachableDocs(read: (file: string) => string | null = file => {
  try {
    return readFileSync(join(root, file), 'utf8')
  } catch {
    return null
  }
}): Set<string> {
  const seen = new Set<string>()
  const queue = [...ROOTS]
  while (queue.length > 0) {
    const file = queue.shift()
    if (file === undefined || seen.has(file)) continue
    const text = read(file)
    if (text === null) continue
    seen.add(file)
    for (const url of extractLinks(text)) {
      const target = resolveDocLink(file, url)
      if (target !== null && !seen.has(target)) queue.push(target)
    }
  }
  return seen
}

/** Run the gate. */
export function run(): never {
  const docs = uniqueRepoFiles(PATTERNS)
  if (docs.length === 0) {
    console.error(`${GATE}: no documentation found`)
    process.exit(1)
  }
  const reachable = reachableDocs()
  const violations = docs.filter(doc => !reachable.has(doc)).map(doc => `${doc}: unreachable from ${ROOTS.join(' or ')}`)
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
