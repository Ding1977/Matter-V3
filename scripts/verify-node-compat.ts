import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-node-compat'
const CONFIG = 'scripts/node-compat.json'

/** Whether a version satisfies space-separated comparators such as `>=24 <25`. */
export function satisfies(version: string, range: string): boolean {
  const parse = (value: string): number[] => value.split('.').map(part => Number.parseInt(part, 10))
  const compare = (left: number[], right: number[]): number => {
    for (let index = 0; index < 3; index += 1) {
      const difference = (left[index] ?? 0) - (right[index] ?? 0)
      if (difference !== 0) return difference
    }
    return 0
  }
  const current = parse(version)
  return range.trim().split(/\s+/).every(comparator => {
    const match = /^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2})$/.exec(comparator)
    if (match === null) return false
    const operator = match[1] ?? '='
    const difference = compare(current, parse(match[2]))
    if (operator === '>=') return difference >= 0
    if (operator === '>') return difference > 0
    if (operator === '<=') return difference <= 0
    if (operator === '<') return difference < 0
    return difference === 0
  })
}

/** Run the gate. */
export function run(): never {
  const configPath = join(root, CONFIG)
  if (!existsSync(configPath)) {
    console.error(`${GATE}: ${CONFIG} absent; node compatibility lane skipped`)
    process.exit(2)
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as { supported?: string; fixture?: string }
  if (typeof config.supported !== 'string' || config.supported === '') {
    console.error(`${GATE}: ${CONFIG} must declare supported`)
    process.exit(1)
  }
  const version = process.versions.node
  if (!satisfies(version, config.supported)) {
    return report(GATE, [`running Node ${version} does not satisfy ${config.supported}`])
  }
  if (typeof config.fixture !== 'string' || !existsSync(join(root, config.fixture))) {
    console.error(`${GATE}: ${CONFIG} fixture absent; node compatibility lane skipped`)
    process.exit(2)
  }
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(root, config.fixture)], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    console.error(`${GATE}: compatibility fixture failed`)
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    process.exit(1)
  }
  return report(GATE, [])
}

if (isMain(import.meta.url)) run()
