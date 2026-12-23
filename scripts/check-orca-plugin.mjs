#!/usr/bin/env node
// Local-only Orca plugin check: needs the Orca desktop runtime/CLI on this machine.
// GitHub CI has no Orca CLI, so `.github/workflows/ci.yml` does not run this command.
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pluginDir = join(root, 'plugins', 'orca-matter-panel')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: pluginDir, stdio: 'inherit' })
  if (result.error) {
    console.error(`check-orca-plugin: ${command} failed to start: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const probe = spawnSync('orca', ['plugin', '--help'], { cwd: pluginDir, stdio: 'ignore' })
if (probe.error || probe.status !== 0) {
  console.error('check-orca-plugin: 需要本机 Orca Desktop/CLI（orca 命令）；GitHub CI 不运行此本地检查。')
  process.exit(1)
}

run('orca', ['plugin', 'types', '.'])
run('pnpm', ['exec', 'tsc', '-p', '.'])
run('orca', ['plugin', 'validate', '.', '--json'])
run('orca', ['plugin', 'test', '.', '--json'])
run('orca', ['plugin', 'check', '.', '--json'])
