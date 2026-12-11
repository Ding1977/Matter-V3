import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-approval-policy'

/** Approval policy shape. */
export interface ApprovalPolicy {
  requiredApprovals?: number
  codeowners?: string[]
  paths?: { glob?: string; requiredApprovals?: number }[]
}

/** Validate the weighted approval policy. */
export function checkApprovalPolicy(policy: ApprovalPolicy): string[] {
  const errors: string[] = []
  if (!Number.isInteger(policy.requiredApprovals) || (policy.requiredApprovals ?? 0) < 1) {
    errors.push('requiredApprovals must be a positive integer')
  }
  const owners = policy.codeowners ?? []
  if (owners.length === 0) errors.push('codeowners must not be empty')
  if (new Set(owners).size !== owners.length) errors.push('codeowners must be unique')
  for (const owner of owners) {
    if (!/^@[a-z0-9-]+$/i.test(owner)) errors.push(`codeowner ${owner} must look like @name`)
  }
  const globs = new Set<string>()
  for (const entry of policy.paths ?? []) {
    if (typeof entry.glob !== 'string' || entry.glob.startsWith('/') || entry.glob.includes('..')) {
      errors.push(`path glob ${JSON.stringify(entry.glob)} must be repository-relative`)
      continue
    }
    if (globs.has(entry.glob)) errors.push(`duplicate path glob ${entry.glob}`)
    globs.add(entry.glob)
    if (!Number.isInteger(entry.requiredApprovals) || (entry.requiredApprovals ?? 0) < 1) {
      errors.push(`path ${entry.glob}: requiredApprovals must be a positive integer`)
    }
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const rel = process.env.APPROVAL_POLICY ?? 'scripts/approval-policy.json'
  const path = join(root, rel)
  if (!existsSync(path)) {
    console.error(`${GATE}: ${rel} absent; approval-policy lane skipped`)
    process.exit(2)
  }
  return report(GATE, checkApprovalPolicy(JSON.parse(readFileSync(path, 'utf8')) as ApprovalPolicy))
}

if (isMain(import.meta.url)) run()
