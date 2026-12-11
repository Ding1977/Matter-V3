import { isMain } from './lib/cli.ts'
import { runVitestLane, type VitestLane } from './lib/vitest.ts'

/** Unit lane: library self-tests under `scripts/lib/`. */
export const LANE: VitestLane = { gate: 'verify-unit', lane: 'unit', filters: ['scripts/lib'] }

/** Run the unit suite. */
export function run(): never {
  return runVitestLane(LANE)
}

if (isMain(import.meta.url)) run()
