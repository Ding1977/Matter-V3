import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { readFrontmatter } from './lib/frontmatter.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-issue-management'

/** Allowed issue priorities and labels. */
export interface IssueConfig {
  priorities?: string[]
  labels?: string[]
}

/** Validate one issue file against the configured taxonomy. */
export function checkIssue(file: string, text: string, config: IssueConfig): string[] {
  const errors: string[] = []
  const { data, body } = readFrontmatter(text)
  const priorities = new Set(config.priorities ?? [])
  const labels = new Set(config.labels ?? [])
  if (priorities.size === 0) errors.push('configuration has no priorities')
  if (!priorities.has(String(data.priority ?? ''))) errors.push(`${file}: priority must be one of ${[...priorities].join(', ')}`)
  const declared = data.labels
  if (!Array.isArray(declared) || declared.length === 0) {
    errors.push(`${file}: labels must be a non-empty list`)
  } else {
    for (const label of declared) {
      if (!labels.has(String(label))) errors.push(`${file}: unknown label ${JSON.stringify(label)}`)
    }
  }
  if (!body.trimStart().startsWith('# ')) errors.push(`${file}: body must start with a level-1 title`)
  return errors
}

function issueFiles(dir: string): string[] {
  const files: string[] = []
  const visit = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry)
      if (statSync(path).isDirectory()) visit(path)
      else if (entry.endsWith('.md')) files.push(path)
    }
  }
  visit(dir)
  return files
}

/** Run the gate. */
export function run(): never {
  const issueRoot = process.env.ISSUE_ROOT ?? 'docs/issues'
  const configPath = process.env.ISSUE_CONFIG ?? 'scripts/issue-management.json'
  const base = join(root, issueRoot)
  if (!existsSync(base) || !existsSync(join(root, configPath))) {
    console.error(`${GATE}: ${issueRoot}/ or ${configPath} absent; issue-management lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(join(root, configPath), 'utf8')) as IssueConfig
  const violations = issueFiles(base).flatMap(path =>
    checkIssue(relative(root, path).split('\\').join('/'), readFileSync(path, 'utf8'), config))
  return report(GATE, violations)
}

if (isMain(import.meta.url)) run()
