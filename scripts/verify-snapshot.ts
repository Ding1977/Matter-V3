import { join } from 'node:path'
import { isMain } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { parseSnapshotMode, runSnapshotLane } from './lib/scenarios.ts'

const GATE = 'verify-snapshot'
const FIXTURE = process.env.SNAPSHOT_FIXTURE_ROOT ?? 'scripts/__fixtures__/snapshots'
const SCENARIO = 'scenario.ts'
const SNAPSHOT = 'expected/scenario.snap'

export { parseSnapshotMode }

/** Compare a recorded snapshot with the scenario output. */
export function compareSnapshot(expected: string, actual: string): string[] {
  const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
  if (normalize(expected) === normalize(actual)) return []
  return [`scenario output differs from ${SNAPSHOT}`]
}

/** Run the gate. */
export function run(): never {
  return runSnapshotLane({
    gate: GATE,
    lane: 'snapshot',
    scenario: join(root, FIXTURE, SCENARIO),
    snapshot: join(root, FIXTURE, SNAPSHOT),
    scenarioLabel: `${FIXTURE}/${SCENARIO}`,
    snapshotLabel: `${FIXTURE}/${SNAPSHOT}`,
    compare: compareSnapshot,
  })
}

if (isMain(import.meta.url)) run()
