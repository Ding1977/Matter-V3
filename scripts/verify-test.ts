import { isMain } from './lib/cli.ts'
import { runVitestLane, type VitestLane } from './lib/vitest.ts'

/** Full test lane: the repository's whole Vitest suite. */
export const LANE: VitestLane = { gate: 'verify-test', lane: 'test' }

/** Run the full gate self-test suite. */
export function run(): never {
  return runVitestLane(LANE)
}

if (isMain(import.meta.url)) run()
