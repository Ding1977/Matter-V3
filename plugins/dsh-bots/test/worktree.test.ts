import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { WorktreeError, WorktreeManager, exportLegacyWorktreeRows, parseWorktreePorcelain } from '../src/host/worktree.ts'
import { createStorageHarness } from './support.ts'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim()
}

interface WorktreeEnv {
  readonly root: string
  readonly repo: string
  readonly basePath: string
  readonly realBasePath: string
  readonly manager: WorktreeManager
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  dispose(): Promise<void>
}

async function createEnv(): Promise<WorktreeEnv> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bots-wt-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.email', 'bots@test.local'])
  git(repo, ['config', 'user.name', 'Bots Test'])
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  writeFileSync(join(repo, '.gitignore'), '.env.local\n*.secret.txt\nignored-cache/\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  const basePath = join(root, 'worktrees')
  const realBasePath = join(realpathSync(root), 'worktrees')
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = { value: 100_000 }
  const config = Config({
    botsRoot: join(root, 'bots'),
    worktree: { basePath },
  } as BotsConfig) as BotsConfig
  const queue = new SerialQueue()
  await domain.table('bots').put('bot_1', {
    id: 'bot_1', hostId: 'local', name: 'Bot', folder: 'bot', homeDir: join(root, 'bots', 'bot'),
    agentPreset: 'matter', homeSessionState: 'ready', homeSessionId: 'session-home-bot_1',
    whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
  } as never)
  const manager = new WorktreeManager(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
  })
  return {
    root,
    repo,
    basePath,
    realBasePath,
    manager,
    domain,
    clock,
    async dispose() {
      await harness.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

interface PreflightError extends Error {
  code?: string
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<PreflightError> {
  try {
    await promise
    assert.fail(`expected ${code}`)
  } catch (error) {
    const typed = error as PreflightError
    assert.equal(typed.code, code)
    return typed
  }
}

test('parseWorktreePorcelain handles main, linked, locked, prunable, and detached entries', () => {
  const parsed = parseWorktreePorcelain([
    'worktree /repo/main',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo/wt',
    'HEAD 2222222222222222222222222222222222222222',
    'detached',
    'locked reason here',
    'prunable gitdir file points to non-existent location',
    '',
  ].join('\n'))
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0]?.branch, 'main')
  assert.equal(parsed[1]?.detached, true)
  assert.equal(parsed[1]?.branch, undefined)
  assert.deepEqual(parsed[1]?.locked, { reason: 'reason here' })
  assert.equal(parsed[1]?.prunable, true)
})

test('WorktreeManager creates linked worktrees with metadata, branch, base, and owner bot', async () => {
  const env = await createEnv()
  try {
    const created = await env.manager.create({
      repoPath: env.repo,
      name: 'task-one',
      ownerBotId: 'bot_1',
      ownerIssueId: 'ISS-1',
      workerRunId: 'wr_1',
    })
    const repoReal = realpathSync(env.repo)
    assert.equal(created.repoPath, repoReal)
    assert.equal(created.path, join(env.realBasePath, 'repo', 'task-one'))
    assert.equal(created.branch, 'bot/task-one')
    assert.equal(created.state, 'active')
    assert.equal(created.isMain, false)
    assert.equal(created.ownerBotId, 'bot_1')
    assert.equal(created.ownerIssueId, 'ISS-1')
    assert.equal(created.workerRunId, 'wr_1')
    assert.equal(created.baseBranch, 'main')
    assert.match(created.baseOid ?? '', /^[0-9a-f]{40}$/)
    assert.equal(created.worktreeId, `${repoReal}::${created.path}`)
    assert.equal(git(created.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'bot/task-one')
    assert.equal(git(created.path, ['rev-parse', 'HEAD']), created.baseOid)

    const listed = await env.manager.list(env.repo)
    assert.equal(listed.length, 2)
    const main = listed.find(item => item.isMain)
    const linked = listed.find(item => !item.isMain)
    assert.equal(main?.branch, 'main')
    assert.equal(linked?.worktreeId, created.worktreeId)
    assert.equal(linked?.ownerBotId, 'bot_1')
    assert.equal(linked?.workerRunId, 'wr_1')
    assert.equal(linked?.state, 'active')

    // #186: the legacy `worktrees` table declaration is gone — the gap adapter writes no rows.
    assert.throws(() => env.domain.table('worktrees' as never), /declares no table/)
    assert.equal(created.state, 'active')

  } finally {
    await env.dispose()
  }
})

test('WorktreeManager avoids active collisions, preserves retired names, and guards branches', async () => {
  const env = await createEnv()
  try {
    const first = await env.manager.create({ repoPath: env.repo, name: 'feature' })
    const second = await env.manager.create({ repoPath: env.repo, name: 'feature' })
    assert.equal(first.path, join(env.realBasePath, 'repo', 'feature'))
    assert.equal(second.path, join(env.realBasePath, 'repo', 'feature-2'))
    assert.equal(second.branch, 'bot/feature-2')

    const removed = await env.manager.remove({ worktreeId: first.worktreeId })
    assert.equal(removed.removed, true)
    assert.equal(removed.branchDeleted, false)
    const listed = await env.manager.list(env.repo)
    assert.equal(listed.some(item => item.worktreeId === first.worktreeId), false)

    // Removing the checkout keeps its branch, so a new worktree with that name
    // avoids the branch by suffixing the tier (git is the only authority; no retired-name table).
    const third = await env.manager.create({ repoPath: env.repo, name: 'feature' })
    assert.equal(third.path, join(env.realBasePath, 'repo', 'feature-3'))
    assert.equal(third.branch, 'bot/feature-3')

    // Explicit branch collision is rejected.
    await expectCode(env.manager.create({ repoPath: env.repo, branch: 'bot/feature-3', name: 'other' }), 'worktree/branch-exists')
    // Invalid names and non-repositories fail clearly.
    await expectCode(env.manager.create({ repoPath: env.repo, name: '../escape' }), 'worktree/invalid-name')
    await expectCode(env.manager.list(join(env.root, 'not-a-repo')), 'worktree/not-a-repository')
    await expectCode(env.manager.create({ repoPath: join(env.root, 'missing') }), 'worktree/not-a-repository')
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager preflight rejects dirty worktrees and reports local-only at-risk files', async () => {
  const env = await createEnv()
  try {
    const created = await env.manager.create({ repoPath: env.repo, name: 'dirty' })
    writeFileSync(join(created.path, 'README.md'), 'changed\n')
    writeFileSync(join(created.path, '.env.local'), 'SECRET=local\n')
    const preflight = await env.manager.preflightRemove(created.worktreeId)
    assert.equal(preflight.clean, false)
    assert.equal(preflight.dirty, true)
    assert.ok(preflight.reasons.includes('dirty-worktree'))
    assert.ok(preflight.reasons.includes('at-risk-local-files'))
    assert.equal(preflight.atRiskLocalFiles?.count, 1)
    assert.deepEqual(preflight.atRiskLocalFiles?.samplePaths, ['.env.local'])
    assert.equal(preflight.atRiskLocalFiles?.complete, true)
    assert.equal(preflight.unpushedCommits, false)

    await expectCode(env.manager.remove({ worktreeId: created.worktreeId }), 'worktree/preflight-failed')
    // A fresh non-forced preflight still reports the same blockers.
    const forcedPreflight = await env.manager.preflightRemove(created.worktreeId, { force: true })
    assert.equal(forcedPreflight.clean, true)
    assert.equal(forcedPreflight.dirty, true)
    const forceRemoved = await env.manager.remove({ worktreeId: created.worktreeId, force: true })
    assert.equal(forceRemoved.removed, true)
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager rejects unmerged branch deletion, guards unpushed commits, and allows merged deletion', async () => {
  const env = await createEnv()
  try {
    const unpushed = await env.manager.create({ repoPath: env.repo, name: 'unpushed' })
    writeFileSync(join(unpushed.path, 'work.txt'), 'new\n')
    git(unpushed.path, ['add', 'work.txt'])
    git(unpushed.path, ['commit', '-m', 'local only'])
    const preflight = await env.manager.preflightRemove(unpushed.worktreeId)
    assert.equal(preflight.clean, false)
    assert.equal(preflight.unpushedCommits, true)
    assert.ok(preflight.reasons.includes('unpushed-commits'))
    await expectCode(env.manager.remove({ worktreeId: unpushed.worktreeId }), 'worktree/preflight-failed')
    // Even with force, deleting an unmerged branch is refused before removal.
    await expectCode(env.manager.remove({ worktreeId: unpushed.worktreeId, force: true, deleteBranch: true }), 'worktree/branch-not-merged')
    assert.equal(git(unpushed.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'bot/unpushed')
    const forced = await env.manager.remove({ worktreeId: unpushed.worktreeId, force: true })
    assert.equal(forced.removed, true)
    assert.equal(forced.branchDeleted, false)

    const merged = await env.manager.create({ repoPath: env.repo, name: 'merged' })
    const clean = await env.manager.remove({ worktreeId: merged.worktreeId, deleteBranch: true })
    assert.equal(clean.removed, true)
    assert.equal(clean.branchDeleted, true)
    const branchList = git(env.repo, ['branch', '--list', 'bot/merged'])
    assert.equal(branchList, '')
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager preserves detached HEAD as a ref before removal', async () => {
  const env = await createEnv()
  try {
    const created = await env.manager.create({ repoPath: env.repo, name: 'detached' })
    const head = git(created.path, ['rev-parse', 'HEAD'])
    git(created.path, ['checkout', '--detach', 'HEAD'])
    const removed = await env.manager.remove({ worktreeId: created.worktreeId })
    assert.equal(removed.removed, true)
    assert.match(removed.preservedRef ?? '', /^refs\/dsh-bots\/preserved\/detached-/)
    assert.equal(git(env.repo, ['rev-parse', removed.preservedRef as string]), head)
    assert.equal(existsSync(created.path), false)
    assert.throws(() => env.domain.table('worktrees' as never), /declares no table/)
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager serializes concurrent creates and reclaims expired lock markers', async () => {
  const env = await createEnv()
  try {
    const [left, right] = await Promise.all([
      env.manager.create({ repoPath: env.repo, name: 'parallel' }),
      env.manager.create({ repoPath: env.repo, name: 'parallel' }),
    ])
    const paths = [left.path, right.path].sort()
    assert.deepEqual(paths, [join(env.realBasePath, 'repo', 'parallel'), join(env.realBasePath, 'repo', 'parallel-2')])

    const repoReal = realpathSync(env.repo)
    const lockDir = join(env.basePath, '.locks')
    const lockPath = join(lockDir, `${createHash('sha256').update(repoReal).digest('hex').slice(0, 24)}.lock`)
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: env.clock.value, owner: 'dsh-bots:test', repoId: repoReal }))
    await expectCode(env.manager.create({ repoPath: env.repo, name: 'blocked' }), 'worktree/locked')
    // Once the lock exceeds lockTtlMs it is reclaimed.
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: env.clock.value - 300_001, owner: 'dsh-bots:test', repoId: repoReal }))
    const recovered = await env.manager.create({ repoPath: env.repo, name: 'recovered' })
    assert.equal(recovered.branch, 'bot/recovered')
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager errors carry stable WorktreeError codes', async () => {
  const env = await createEnv()
  try {
    await expectCode(env.manager.preflightRemove('missing::id'), 'worktree/not-found')
    await expectCode(env.manager.remove({ worktreeId: '' }), 'worktree/invalid-request')
    const err = await env.manager.create({ repoPath: env.repo, name: 'ok-name' }).catch((error: unknown) => error)
    assert.equal(err instanceof WorktreeError, false)
  } finally {
    await env.dispose()
  }
})


test('exportLegacyWorktreeRows reads frozen legacy worktrees documents from the storage directory without a domain declaration', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bots-wt-legacy-'))
  try {
    const unit = join(root, 'dsh_bots')
    mkdirSync(join(unit, 'worktrees'), { recursive: true })
    const legacy = { worktreeId: 'repo::/tmp/wt', repoId: 'repo', path: '/tmp/wt', state: 'removed', createdAt: 1, updatedAt: 2 }
    writeFileSync(join(unit, 'worktrees', 'wt_1.json'), JSON.stringify({ version: 5, record: legacy }) + '\n')
    writeFileSync(join(unit, 'worktrees', 'wt_bad.json'), '{not json')
    writeFileSync(join(unit, 'worktrees', 'notes.txt'), 'ignored')
    const rows = exportLegacyWorktreeRows(unit)
    assert.deepEqual(rows, [{ key: 'wt_1', value: legacy }])
    // Missing directory is an empty export, never an error and never a write.
    assert.deepEqual(exportLegacyWorktreeRows(join(root, 'other')), [])
    assert.equal(existsSync(join(root, 'other')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
