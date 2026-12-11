import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-bench'
const FIXTURE = process.env.BENCH_FIXTURE_ROOT ?? 'scripts/__fixtures__/bench'

/** One benchmark measurement. */
export interface BenchResult {
  name: string
  iterations: number
  ms: number
}

/** One benchmark budget. */
export interface BenchBudget {
  maxMs: number
  minIterations: number
}

/** Check one measurement against its budget. */
export function checkBudget(result: BenchResult, budget: BenchBudget): string[] {
  const errors: string[] = []
  if (result.ms > budget.maxMs) errors.push(`${result.name}: ${result.ms.toFixed(2)}ms > ${budget.maxMs}ms`)
  if (result.iterations < budget.minIterations) {
    errors.push(`${result.name}: ${result.iterations} iterations < ${budget.minIterations}`)
  }
  return errors
}

/** Run the gate. */
export function run(): never {
  const scenario = join(root, FIXTURE, 'scenario.ts')
  const budgetsPath = join(root, FIXTURE, 'budgets.json')
  if (!existsSync(scenario) || !existsSync(budgetsPath)) {
    console.error(`${GATE}: ${FIXTURE} has no benchmark corpus; bench lane skipped`)
    process.exit(2)
  }
  const result = spawnSync(process.execPath, ['--import', 'tsx', scenario], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    console.error(`${GATE}: benchmark failed`)
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    process.exit(1)
  }
  let measured: BenchResult
  try {
    measured = JSON.parse((result.stdout ?? '').trim()) as BenchResult
  } catch (_malformedJson) {
    console.error(`${GATE}: benchmark output is not JSON`)
    process.exit(1)
  }
  const budgets = JSON.parse(readFileSync(budgetsPath, 'utf8')) as Record<string, BenchBudget>
  const budget = budgets[measured.name]
  if (budget === undefined) return report(GATE, [`${measured.name}: no budget declared`])
  const errors = checkBudget(measured, budget)
  if (errors.length === 0) console.log(`${GATE}: ${measured.name} ${measured.ms.toFixed(2)}ms <= ${budget.maxMs}ms`)
  return report(GATE, errors)
}

if (isMain(import.meta.url)) run()
