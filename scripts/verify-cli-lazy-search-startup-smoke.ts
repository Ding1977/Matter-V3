import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { isMain, report } from './lib/cli.ts'
import { root } from './lib/repo-files.ts'

const GATE = 'verify-cli-lazy-search-startup-smoke'
const ENTRY = 'bin/lazy.mjs'
const DEFAULT_BUDGET_MS = 1500

/** One observed CLI invocation. */
export interface LazyRun {
  status: number | null
  /** Whether the lazily imported search module wrote its marker. */
  marker: boolean
  /** Wall-clock duration of the process. */
  ms: number
}

const inBudget = (ms: number, budget: number): boolean => ms <= budget

/** Check that help stays lazy and search actually loads the module. */
export function checkLazySearch(help: LazyRun, search: LazyRun, budget = DEFAULT_BUDGET_MS): string[] {
  const errors: string[] = []
  if (help.status !== 0) errors.push(`help exited with ${String(help.status)}`)
  if (help.marker) errors.push('help imported the lazy search module; startup path is no longer lazy')
  if (!inBudget(help.ms, budget)) errors.push(`help startup took ${help.ms}ms > ${budget}ms budget`)
  if (search.status !== 0) errors.push(`search exited with ${String(search.status)}`)
  if (!search.marker) errors.push('search did not load the search module; the lazy path is broken')
  return errors
}

/** Run the CLI once and report its exit status, marker state, and duration. */
function runOnce(entry: string, args: string[], marker: string): LazyRun {
  rmSync(marker, { force: true })
  const started = Date.now()
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, LAZY_MARKER: marker },
  })
  const ms = Date.now() - started
  return { status: result.status, marker: existsSync(marker) && readFileSync(marker, 'utf8').includes('search-loaded'), ms }
}

/** Run the gate. */
export function run(): never {
  const builtRoot = process.env.BUILT_BIN_ROOT ?? 'dist'
  const entry = join(root, builtRoot, ENTRY)
  if (!existsSync(entry)) {
    console.error(`${GATE}: ${builtRoot}/${ENTRY} absent; lazy-search smoke skipped`)
    process.exit(2)
  }
  const budget = Number.parseInt(process.env.LAZY_STARTUP_BUDGET_MS ?? String(DEFAULT_BUDGET_MS), 10)
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lazy-'))
  try {
    const help = runOnce(entry, ['help'], join(dir, 'help.marker'))
    const search = runOnce(entry, ['search', 'needle'], join(dir, 'search.marker'))
    return report(GATE, checkLazySearch(help, search, budget))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (isMain(import.meta.url)) run()
