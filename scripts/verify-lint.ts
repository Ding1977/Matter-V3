import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-lint'

/** Linters this repository accepts, in preference order. */
export const LINTERS = ['oxlint', 'eslint'] as const

/** Resolve the first installed linter binary. */
export function resolveLinter(has: (name: string) => boolean): string | null {
  return LINTERS.find(name => has(name)) ?? null
}

/** Count lint problems reported by a linter's summary line. */
export function lintProblemCount(output: string): number {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '')
  const findings = plain.split('\n').filter(line => /:\d+:\d+: (?:warning|error)\b/.test(line))
  if (findings.length > 0) return findings.length
  const summary = /(?:✖|x)\s+(\d+)\s+problems?/i.exec(plain)
  if (summary !== null) return Number(summary[1])
  const found = /Found\s+(\d+)\s+(?:error|warning)/i.exec(plain)
  return found === null ? 0 : Number(found[1])
}

/** Run the gate. */
export function run(): never {
  const binDir = join(root, 'node_modules', '.bin')
  const linter = resolveLinter(name => existsSync(join(binDir, name)))
  if (linter === null) {
    console.error(`${GATE}: no ${LINTERS.join(' or ')} installed; lint lane skipped`)
    process.exit(2)
  }
  if (!existsSync(join(root, 'scripts'))) {
    console.error(`${GATE}: scripts/ absent; lint lane skipped`)
    process.exit(2)
  }
  const args = linter === 'oxlint' ? ['--deny-warnings', 'scripts'] : ['--max-warnings', '0', 'scripts']
  const result = spawnSync(join(binDir, linter), args, {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status === 0) return report(GATE, [])
  const count = lintProblemCount(output)
  const summary = count === 0 ? 'lint failed without a parsed problem count' : `${count} lint problem(s)`
  return report(GATE, [summary, ...output.trim().split('\n').slice(-20)])
}

if (isMain(import.meta.url)) run()
