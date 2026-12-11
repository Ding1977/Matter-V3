import { join } from 'node:path'
import { isMain } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { runSnapshotLane } from './lib/scenarios.ts'

const GATE = 'verify-web-snapshot'
const FIXTURE = process.env.WEB_SNAPSHOT_ROOT ?? 'apps/web/tests/expected'
const RENDER = 'render.ts'
const SNAPSHOT = 'expected/page.snap'

/** Compare a rendered page snapshot with the committed expectation. */
export function compareWebSnapshot(expected: string, actual: string): string[] {
  const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
  if (normalize(expected) === normalize(actual)) return []
  return [`rendered page differs from ${SNAPSHOT}`]
}

/** Run the gate. */
export function run(): never {
  return runSnapshotLane({
    gate: GATE,
    lane: 'web-snapshot',
    scenario: join(root, FIXTURE, RENDER),
    snapshot: join(root, FIXTURE, SNAPSHOT),
    scenarioLabel: `${FIXTURE}/${RENDER}`,
    snapshotLabel: `${FIXTURE}/${SNAPSHOT}`,
    compare: compareWebSnapshot,
  })
}

if (isMain(import.meta.url)) run()
