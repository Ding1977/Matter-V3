import { isMain } from './lib/cli.ts'
import { runTextGate } from './lib/repo-files.ts'

const GATE = 'verify-public-repository-links'
const PATTERNS = ['AGENTS.md', 'docs/**/*.md', '.agents/**/*.md', 'scripts/**/*.ts']
const ALLOWED = new Set(['deepseek-ai'])
const GITHUB = /https?:\/\/(?:(?:www\.|raw\.)?github\.com|raw\.githubusercontent\.com)\/([^/\s)#]+)/g

/** Find GitHub links that point outside the allowed organization. */
export function findDisallowedLinks(text: string): string[] {
  const links: string[] = []
  for (const match of text.matchAll(GITHUB)) {
    if (!ALLOWED.has(match[1])) links.push(match[0])
  }
  return links
}

/** Run the gate. */
export function run(): never {
  return runTextGate(GATE, PATTERNS, (file, text) => findDisallowedLinks(text)
    .map(link => `${file}: disallowed repository link ${link}`))
}

if (isMain(import.meta.url)) run()
