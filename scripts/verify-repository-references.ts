import { isMain } from './lib/cli.ts'
import { runTextGate } from './lib/repo-files.ts'

const GATE = 'verify-repository-references'
const PATTERNS = ['AGENTS.md', 'docs/**/*.md', '.agents/**/*.md', 'scripts/**/*.ts']
const BARE_COMMIT = /(?<![0-9A-Za-z/])[0-9a-f]{7,40}(?![0-9A-Za-z/])/g

/** Find bare commit identifiers that contain a hexadecimal letter. */
export function findBareCommits(text: string): string[] {
  const commits: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/https?:\/\//.test(line)) continue
    for (const match of line.matchAll(BARE_COMMIT)) {
      if (/[a-f]/.test(match[0])) commits.push(match[0])
    }
  }
  return commits
}

/** Run the gate. */
export function run(): never {
  return runTextGate(GATE, PATTERNS, (file, text) => findBareCommits(text)
    .map(commit => `${file}: bare commit ${commit}; cite a tag, PR, or issue instead`))
}

if (isMain(import.meta.url)) run()
