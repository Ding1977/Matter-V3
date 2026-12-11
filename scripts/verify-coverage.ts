import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-coverage'
const FIXTURE = process.env.TEST_FIXTURE_ROOT ?? 'scripts/__fixtures__/tests'

interface Metric {
  pct?: number
}

interface SummaryEntry {
  lines?: Metric
  functions?: Metric
  branches?: Metric
  statements?: Metric
}

/** Require 100% on every metric for every covered source file. */
export function checkCoverage(summary: Record<string, SummaryEntry>): string[] {
  const files = Object.entries(summary).filter(([file]) => file !== 'total')
  if (files.length === 0) return ['coverage summary has no source files']
  const errors: string[] = []
  for (const [file, entry] of files) {
    for (const metric of ['lines', 'functions', 'branches', 'statements'] as const) {
      const pct = entry[metric]?.pct
      if (pct !== 100) errors.push(`${file}: ${metric} ${pct ?? 'unknown'}% < 100%`)
    }
  }
  return errors
}

/** Run the gate against the fixture test lane. */
export function run(): never {
  const config = join(root, FIXTURE, 'vitest.config.ts')
  if (!existsSync(config)) {
    console.error(`${GATE}: ${FIXTURE}/vitest.config.ts absent; test lane skipped`)
    process.exit(2)
  }
  const binary = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vitest.cmd' : 'vitest')
  if (!existsSync(binary)) {
    console.error(`${GATE}: vitest not installed; test lane skipped`)
    process.exit(2)
  }
  const result = spawnSync(binary, ['run', '--coverage', '--config', config], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    console.error(`${GATE}: fixture tests failed`)
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    process.exit(1)
  }
  const summaryPath = join(root, FIXTURE, '.coverage', 'coverage-summary.json')
  if (!existsSync(summaryPath)) {
    console.error(`${GATE}: missing ${FIXTURE}/.coverage/coverage-summary.json`)
    process.exit(1)
  }
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as Record<string, SummaryEntry>
  return report(GATE, checkCoverage(summary))
}

if (isMain(import.meta.url)) run()
