import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-windows-site'
const OUT = process.env.DOCS_SITE_OUT ?? 'dist/site'
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** Every Windows-facing portability check over a built site. */
export function checkWindowsSite(files: Map<string, string>): string[] {
  const errors: string[] = []
  if (!files.has('index.html')) errors.push('site has no index.html')
  const lowered = new Map<string, string>()
  for (const key of files.keys()) {
    const lower = key.toLowerCase()
    const previous = lowered.get(lower)
    if (previous !== undefined) errors.push(`${key}: collides with ${previous} on a case-insensitive filesystem`)
    else lowered.set(lower, key)
    for (const segment of key.split('/')) {
      if (RESERVED.test(segment)) errors.push(`${key}: segment ${segment} is reserved on Windows`)
      if (/[. ]$/.test(segment)) errors.push(`${key}: segment ${JSON.stringify(segment)} ends with a dot or space`)
    }
  }
  for (const [key, text] of files) {
    if (!key.endsWith('.html')) continue
    for (const match of text.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const href = match[1]
      if (/^(?:https?:|mailto:|#)/.test(href)) continue
      if (href.includes('\\')) errors.push(`${key}: link ${href} uses a backslash`)
      if (/^(?:file:\/\/|[A-Za-z]:\\|\/(?:Users|home)\/)/.test(href)) {
        errors.push(`${key}: link ${href} leaks an absolute filesystem path`)
      }
      if (!href.startsWith('/')) continue
      const target = href.split(/[?#]/)[0]?.replace(/^\//, '') ?? ''
      if (target !== '' && !files.has(target)) errors.push(`${key}: link ${href} does not resolve in the site`)
    }
  }
  return errors
}

/** Read every emitted site file. */
function readSite(outRoot: string): Map<string, string> {
  const files = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else files.set(relative(outRoot, path).split(sep).join('/'), readFileSync(path, 'utf8'))
    }
  }
  walk(outRoot)
  return files
}

/** Run the gate. */
export function run(): never {
  const outRoot = join(root, OUT)
  if (!existsSync(join(outRoot, 'index.html'))) {
    console.error(`${GATE}: ${OUT}/index.html absent; Windows site lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkWindowsSite(readSite(outRoot)))
}

if (isMain(import.meta.url)) run()
