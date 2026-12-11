import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-stale-pull-requests'

/** Stale pull-request policy shape. */
export interface StalePolicy {
  staleAfterDays?: number
  closeAfterDays?: number
  exemptLabels?: string[]
}

/** Validate the stale pull-request policy. */
export function checkStalePolicy(policy: StalePolicy): string[] {
  const errors: string[] = []
  const stale = policy.staleAfterDays
  const close = policy.closeAfterDays
  if (!Number.isInteger(stale) || (stale ?? 0) < 1) errors.push('staleAfterDays must be a positive integer')
  if (!Number.isInteger(close) || (close ?? 0) < 1) errors.push('closeAfterDays must be a positive integer')
  if (typeof stale === 'number' && typeof close === 'number' && stale >= close) {
    errors.push('staleAfterDays must be smaller than closeAfterDays')
  }
  const labels = policy.exemptLabels ?? []
  if (new Set(labels).size !== labels.length) errors.push('exemptLabels must be unique')
  for (const label of labels) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label)) errors.push(`exempt label ${label} must be kebab-case`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.STALE_POLICY ?? 'scripts/stale-policy.json'
  const path = join(root, rel)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${rel} absent; stale-pull-request lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkStalePolicy(JSON.parse(readFileSync(path, 'utf8')) as StalePolicy))
}

if (isMain(import.meta.url)) run()
