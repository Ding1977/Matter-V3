import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'
import { runScenarioFile } from './lib/scenarios.ts'

const GATE = 'verify-expected-output'
const FIXTURE = process.env.TEST_FIXTURE_ROOT ?? 'scripts/__fixtures__/tests'
const SCENARIO = 'scenario.ts'
const EXPECTED = 'expected/scenario.txt'

/** Compare one scenario's output with its committed expectation. */
export function compareOutput(expected: string, actual: string): string[] {
  const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
  if (normalize(expected) === normalize(actual)) return []
  return ['scenario output differs from the expected file']
}

/** Run the gate against the fixture scenario. */
export function run(): never {
  const scenario = join(root, FIXTURE, SCENARIO)
  const expectedPath = join(root, FIXTURE, EXPECTED)
  if (!existsSync(scenario) || !existsSync(expectedPath)) {
    console.error(`${GATE}: ${FIXTURE} has no scenario/expected pair; test lane skipped`)
    process.exit(2)
  }
  const stdout = runScenarioFile(GATE, scenario, 'scenario')
  return report(GATE, compareOutput(readFileSync(expectedPath, 'utf8'), stdout))
}

if (isMain(import.meta.url)) run()
