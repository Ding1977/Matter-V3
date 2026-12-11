import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { report } from './cli.ts'
import { root } from './repo-files.ts'

/** Parse the snapshot mode; undefined means replay. */
export function parseSnapshotMode(value: string | undefined): 'record' | 'replay' | null {
  if (value === undefined || value === '' || value === 'replay') return 'replay'
  if (value === 'record' || value === 'refresh') return 'record'
  return null
}

/** Run a scenario or render module with tsx and return its stdout. */
export function runScenarioFile(gate: string, scenario: string, label: string): string {
  const result = spawnSync(process.execPath, ['--import', 'tsx', scenario], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    console.error(`${gate}: ${label} failed`)
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    process.exit(1)
  }
  return result.stdout ?? ''
}

/** One snapshot lane's file layout and comparison. */
export interface SnapshotLane {
  gate: string
  /** Absolute path of the scenario or render module. */
  scenario: string
  /** Absolute path of the recorded snapshot. */
  snapshot: string
  /** Scenario path shown in skip messages, relative to the repository root. */
  scenarioLabel: string
  /** Snapshot path shown in violation messages, relative to the repository root. */
  snapshotLabel: string
  /** Lane name used in failure messages. */
  lane: string
  compare: (expected: string, actual: string) => string[]
}

/** Run one record/replay snapshot lane. */
export function runSnapshotLane(spec: SnapshotLane): never {
  const mode = parseSnapshotMode(process.env.DSH_SNAPSHOT)
  if (mode === null) {
    console.error(`${spec.gate}: DSH_SNAPSHOT must be replay or record`)
    process.exit(1)
  }
  if (!existsSync(spec.scenario)) {
    console.error(`${spec.gate}: ${spec.scenarioLabel} absent; ${spec.lane} lane skipped`)
    process.exit(2)
  }
  const stdout = runScenarioFile(spec.gate, spec.scenario, spec.lane)
  if (mode === 'record') {
    mkdirSync(dirname(spec.snapshot), { recursive: true })
    writeFileSync(spec.snapshot, stdout)
    report(spec.gate, [])
  }
  if (!existsSync(spec.snapshot)) {
    console.error(`${spec.gate}: missing ${spec.snapshotLabel}; run with DSH_SNAPSHOT=record`)
    process.exit(1)
  }
  return report(spec.gate, spec.compare(readFileSync(spec.snapshot, 'utf8'), stdout))
}
