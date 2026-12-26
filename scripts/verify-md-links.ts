import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import type { Definition, Image, Link } from 'mdast'
import { toString } from 'mdast-util-to-string'
import { isMain, report } from './lib/cli.ts'
import { parseMarkdown, visitMarkdown } from './lib/markdown.ts'
import { requireFiles, root, uniqueRepoFiles } from './lib/repo-files.ts'

const GATE = 'verify-md-links'

const PATTERNS = [
  'README.md',
  'AGENTS.md',
  'docs/**/*.md',
  '.agents/**/*.md',
  'plugins/dsh-mail/README.md',
  'plugins/dsh-mail/docs/**/*.md',
  'plugins/dsh-mail/.agents/**/*.md',
]

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/** Extract every Markdown link, image, and definition URL from a document. */
export function extractLinks(text: string): string[] {
  const tree = parseMarkdown(text)
  const urls: string[] = []
  visitMarkdown(tree, node => {
    if (node.type === 'link' || node.type === 'image' || node.type === 'definition') {
      urls.push((node as Link | Image | Definition).url)
    }
  })
  return urls
}

/** Compute GitHub-style heading anchors, including duplicate suffixes. */
export function collectAnchors(text: string): Set<string> {
  const tree = parseMarkdown(text)
  const anchors = new Set<string>()
  const seen = new Map<string, number>()
  visitMarkdown(tree, 'heading', node => {
    const base = toString(node)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
    if (base === '') return
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    anchors.add(count === 0 ? base : `${base}-${count}`)
  })
  return anchors
}

/** Split a link into its repository-relative target and fragment. */
export function splitLink(from: string, url: string): { external: boolean; path: string | null; fragment: string | null } {
  const hash = url.indexOf('#')
  const fragment = hash === -1 ? null : url.slice(hash + 1)
  const beforeHash = hash === -1 ? url : url.slice(0, hash)
  if (beforeHash === '') return { external: false, path: resolve(root, from), fragment }
  if (EXTERNAL.test(beforeHash)) return { external: true, path: null, fragment }
  const query = beforeHash.indexOf('?')
  const rawPath = query === -1 ? beforeHash : beforeHash.slice(0, query)
  let decoded = rawPath
  try {
    decoded = decodeURIComponent(rawPath)
  } catch (_malformedEscape) {
    // Keep the raw path; a malformed escape is reported by the missing-file check.
  }
  return { external: false, path: resolve(dirname(resolve(root, from)), decoded), fragment }
}

/** Check one link target; `exists` and `read` are injectable for tests. */
export function checkLink(
  from: string,
  url: string,
  exists: (path: string) => boolean = existsSync,
  read: (path: string) => string = path => readFileSync(path, 'utf8'),
): string | null {
  const link = splitLink(from, url)
  if (link.external || link.path === null) return null
  if (!exists(link.path)) return `missing target: ${url}`
  if (link.fragment === null || link.fragment === '') return null
  if (statSyncSafe(link.path)?.isDirectory()) return null
  if (extname(link.path) !== '.md') return null
  const anchors = collectAnchors(read(link.path))
  if (!anchors.has(link.fragment)) return `missing anchor #${link.fragment}: ${url}`
  return null
}

function statSyncSafe(path: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

/** Run the gate against the repository. */
export function run(): never {
  const files = requireFiles(uniqueRepoFiles(PATTERNS), GATE, PATTERNS)
  const violations: string[] = []
  for (const file of files) {
    const text = readFileSync(resolve(root, file), 'utf8')
    for (const url of extractLinks(text)) {
      const failure = checkLink(file, url)
      if (failure !== null) violations.push(`${file}: ${failure}`)
    }
  }
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
