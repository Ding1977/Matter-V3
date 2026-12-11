#!/usr/bin/env node
import { chmodSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const HOOKS_DIRECTORY = '.githooks'
const HOOKS = ['pre-commit', 'pre-push']

function fail(message) {
  console.error(`install-git-hooks: ${message}`)
  process.exit(1)
}

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    ...options,
  })
  if (result.error !== undefined) fail(result.error.message)
  if (result.status !== 0 && options.allowStatuses?.includes(result.status) !== true) {
    const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : ''
    fail(`git ${args.join(' ')} failed: ${stderr || `exit status ${String(result.status)}`}`)
  }
  return result
}

if (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') process.exit(0)

const inside = git(['rev-parse', '--is-inside-work-tree'], { allowStatuses: [128] })
if (inside.status !== 0 || inside.stdout.trim() !== 'true') process.exit(0)

const toplevel = git(['rev-parse', '--show-toplevel']).stdout.trim()
const hooksPath = join(toplevel, HOOKS_DIRECTORY)
if (!existsSync(hooksPath)) fail(`missing ${hooksPath}`)

// Worktree-local hooks need repository format 1. Setting the extension on a
// format-0 repository is silently ignored, so upgrade the format first.
git(['config', '--local', 'core.repositoryformatversion', '1'])
git(['config', '--local', 'extensions.worktreeConfig', 'true'])
git(['config', '--worktree', 'core.hooksPath', hooksPath])

for (const hook of HOOKS) {
  const file = join(hooksPath, hook)
  if (!existsSync(file)) fail(`missing hook ${file}`)
  chmodSync(file, 0o755)
}

console.log(`install-git-hooks: ${hooksPath}`)
