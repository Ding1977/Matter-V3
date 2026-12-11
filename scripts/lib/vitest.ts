import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { report } from './cli.ts'
import { root } from './repo-files.ts'

/** Read the passed-test summary from Vitest output, ignoring color codes. */
export function parseTestSummary(output: string): { files: number; tests: number } | null {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '')
  const tests = /Tests\s+(\d+) passed/.exec(plain)
  if (tests === null) return null
  const files = /Test Files\s+(\d+) passed/.exec(plain)
  return { files: files === null ? 0 : Number(files[1]), tests: Number(tests[1]) }
}

/** One Vitest lane: either explicit spec files or positional path filters. */
export interface VitestLane {
  gate: string
  /** Lane name used in failure messages. */
  lane: string
  /** Explicit spec files to run. */
  files?: string[]
  /** Positional path filters; empty runs the whole configured suite. */
  filters?: string[]
}

/** Run one Vitest lane and fail on a missing suite or a vacuous run. */
export function runVitestLane(spec: VitestLane): never {
  const entry = join(root, 'node_modules', 'vitest', 'vitest.mjs')
  if (!existsSync(entry)) {
    console.error(`${spec.gate}: vitest is not installed; ${spec.lane} lane skipped`)
    process.exit(2)
  }
  const args = [entry, 'run', '--reporter=dot', ...(spec.files ?? spec.filters ?? [])]
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) {
    return report(spec.gate, [`${spec.lane} suite failed`, ...output.trim().split('\n').slice(-20)])
  }
  const summary = parseTestSummary(output)
  if (summary === null || summary.tests === 0 || summary.files === 0) {
    return report(spec.gate, [`${spec.lane} suite ran no test files; the lane would be vacuous`])
  }
  return report(spec.gate, [])
}
