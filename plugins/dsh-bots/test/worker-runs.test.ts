import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { SchedulerJobRecord } from '../src/host/scheduler.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { DshBotsUsageCollector, type DshBotsUsageState, type UsageProjectionHandle } from '../src/host/usage.ts'
import { WorkerFailure } from '../src/host/worker-types.ts'
import { provide } from './support.ts'
import { createWorkerEnv, waitUntil } from './worker-support.ts'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim()
}

function makeRepo(): { readonly root: string; readonly repo: string; dispose(): void } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-bots-worker-repo-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.email', 'bots@test.local'])
  git(repo, ['config', 'user.name', 'Bots Test'])
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  return { root, repo, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

function jobs(env: Awaited<ReturnType<typeof createWorkerEnv>>): readonly SchedulerJobRecord[] {
  return [...env.domain.table('scheduler_jobs').entries()].map(([, row]) => row as unknown as SchedulerJobRecord)
}

/** Bind a Bot to one Matter issue through `bot_links` (the R3 ownership record). */
async function bindIssue(env: Awaited<ReturnType<typeof createWorkerEnv>>, botId: string, issueId: string): Promise<void> {
  await env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
    linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: env.clock.value,
  } as never)
}

test('startRun validates request bounds, Bot/issue ownership, and adapter availability', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    await bindIssue(env, 'bot_1', 'ISS-1')
    await bindIssue(env, 'bot_2', 'ISS-2')

    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-1', goal: '',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-1', goal: 'x'.repeat(3000),
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'too-large')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-2', goal: 'Do it',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-1', goal: 'Do it', adapter: 'bogus' as never,
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-1', goal: 'Do it', adapter: 'orca-orcad',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'agent_unavailable')
      return true
    })
    // Detect returning unavailable prevents creating a WorkerRun.
    env.fake.overrides.detect = () => ({ available: false, detail: 'preset-missing:matter-worker' })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', issueId: 'ISS-1', goal: 'Do it',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'agent_unavailable')
      assert.equal((error as { details?: { adapter?: string } }).details?.adapter, 'dsh-session')
      return true
    })
    assert.equal(env.runs().length, 0)
    delete env.fake.overrides.detect

    // Missing issue id resolves the Bot's most recently bound Matter issue.
    env.clock.value += 5
    await bindIssue(env, 'bot_1', 'ISS-newest')
    const created = await env.workers.startRun({ botId: 'bot_1', goal: 'Default issue' })
    assert.equal(created.issueId, 'ISS-newest')
    assert.equal(created.adapter, 'dsh-session')
    assert.equal(created.state, 'queued')

    // Archived Bot cannot create workers.
    await env.domain.table('bots').put('bot_arch', {
      id: 'bot_arch', hostId: 'local', name: 'Arch', folder: 'arch', homeDir: join(env.botsRoot, 'arch'),
      agentPreset: 'matter-bot', homeSessionState: 'ready', homeSessionId: 'session-home-bot_arch',
      whoCanAsk: [], paused: false, archivedAt: 1, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    await assert.rejects(env.workers.startRun({ botId: 'bot_arch', issueId: 'ISS-1', goal: 'x' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('worker_start runs the fake adapter end-to-end and settles idempotently with outbox wake', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    env.fake.overrides.wait = () => ({
      state: 'succeeded',
      result: {
        status: 'succeeded',
        summary: 'Implemented X https://example.test/pr/3',
        evidence: [{ kind: 'command', ref: 'npm test', note: 'green' }],
      },
    })
    const run = await env.workers.startRun({
      botId: 'bot_1',
      issueId: 'ISS-1',
      goal: 'Implement X',
      instructions: 'Run tests',
      acceptance: 'All green',
      model: { provider: 'p', model: 'm', reasoningEffort: 'high' },
      budgets: { maxTokens: 100_000 },
    })
    assert.equal(run.state, 'queued')
    assert.equal(run.issueId, 'ISS-1')
    assert.equal(env.runs().length, 1)
    assert.equal(jobs(env).length, 1)
    assert.equal(jobs(env)[0]?.kind, 'worker_start')
    assert.equal(jobs(env)[0]?.state, 'queued')
    assert.equal(env.metrics.get('scheduler_queue_depth'), 1)

    await env.scheduler.tick()
    await env.scheduler.whenIdle()

    const settled = await env.workers.getRun(run.workerRunId)
    assert.ok(settled)
    assert.equal(settled.state, 'succeeded')
    assert.equal(settled.attempt, 1)
    assert.equal(settled.maxAttempts, 6)
    assert.equal(settled.result?.summary, 'Implemented X https://example.test/pr/3')
    assert.equal(settled.result?.evidence?.[0]?.ref, 'npm test')
    assert.equal(settled.finishedAt, env.clock.value)
    assert.equal(settled.handle?.sessionId, 'fake-worker-session-1')
    assert.deepEqual(settled.permissionSnapshot, { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' })
    assert.equal(env.fake.starts.length, 1)
    assert.equal(env.fake.starts[0]?.spec.goal, 'Implement X')
    assert.equal(env.fake.starts[0]?.ctx.workerRunId, run.workerRunId)
    assert.equal(env.fake.starts[0]?.ctx.worktree, join(env.botsRoot, 'bot_1'))
    assert.deepEqual(env.fake.starts[0]?.ctx.permissionSnapshot, { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' })

    assert.equal(env.outbox().length, 1)
    const wakeRow = env.outbox()[0]
    assert.equal(wakeRow?.idempotencyKey, `worker:${run.workerRunId}:settle`)
    assert.equal(wakeRow?.issueId, 'ISS-1')
    assert.equal(wakeRow?.workerRunId, run.workerRunId)
    assert.equal(wakeRow?.kind, 'worker-settled')
    assert.equal(wakeRow?.digestItem.kind, 'worker/settled')
    assert.match(wakeRow?.digestItem.fact ?? '', /Implemented X/)
    assert.ok(Buffer.byteLength(wakeRow?.digestItem.fact ?? '', 'utf8') <= 280)
    assert.deepEqual(wakeRow?.digestItem.completedSteps, ['command:npm test (green)'])
    assert.ok(Buffer.byteLength(JSON.stringify(wakeRow), 'utf8') <= 4096)

    assert.equal(jobs(env)[0]?.state, 'done')
    assert.equal(env.metrics.get('worker_start_total', { adapter: 'dsh-session' }), 1)
    assert.equal(env.metrics.get('worker_settle_total', { adapter: 'dsh-session', status: 'succeeded' }), 1)
    // Logs only contain ids/codes/durations, never result text.
    assert.equal(env.logs.some(line => line.includes('Implemented X')), false)
    assert.equal(env.logs.some(line => line.includes(run.workerRunId)), true)

    // Duplicate settlement path: a later job for the same terminal run is a no-op.
    const duplicate = await env.scheduler.submitJob({
      kind: 'worker_start',
      botId: 'bot_1',
      issueId: 'ISS-1',
      workerRunId: run.workerRunId,
      idempotencyKey: 'dup-worker-start',
      payload: { workerRunId: run.workerRunId },
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal(env.outbox().length, 1)
    const again = await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      workerRunId: run.workerRunId,
      kind: 'worker-settled',
      idempotencyKey: `worker:${run.workerRunId}:settle`,
      digestItem: { kind: 'worker/settled', fact: 'dup' },
    })
    assert.equal(again.created, false)
    assert.equal((await env.workers.getRun(run.workerRunId))?.state, 'succeeded')
    assert.equal(duplicate.created, true)
    const stopped = await env.workers.stopRun('bot_1', run.workerRunId, 'late stop')
    assert.equal(stopped.state, 'succeeded')
    assert.equal(env.outbox().length, 1)
  } finally {
    await env.dispose()
  }
})

test('startRun resolves a local worktree through the gap adapter when ctx.worktrees is absent', async () => {
  const repo = makeRepo()
  const env = await createWorkerEnv({ worktree: { enabled: true } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    const run = await env.workers.startRun({
      botId: 'bot_1',
      issueId: 'ISS-1',
      goal: 'Work in repo',
      repo: repo.repo,
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(run.workerRunId)
    assert.equal(settled?.state, 'succeeded')
    const realCwd = settled?.worktree
    assert.ok(realCwd)
    assert.equal(realCwd?.startsWith(join(realpathSync(env.botsRoot), 'worktrees', 'repo', 'worker-')), true)
    assert.equal(env.fake.starts[0]?.ctx.worktree, realCwd)
    assert.equal(env.fake.starts[0]?.ctx.worktreeStrategy, 'worktree-adapter')
    assert.equal(settled?.worktreeAdapter, 'worktree-adapter')
    assert.equal(settled?.handle?.worktree, realCwd)
    assert.ok(settled?.worktreeId?.includes('::'))
    // #186: the legacy `worktrees` table declaration is gone — the gap adapter writes no rows.
    assert.throws(() => env.domain.table('worktrees' as never), /declares no table/)
    const listed = await env.worktree.list(repo.repo)
    assert.equal(listed.some(item => !item.isMain && item.path === realpathSync(realCwd as string)), true)
    assert.equal(realpathSync(repo.repo).length > 0, true)
  } finally {
    await env.dispose()
    repo.dispose()
  }
})

test('startRun prefers native ctx.worktrees for local workers and falls back to the gap adapter when rejected', async () => {
  const repo = makeRepo()
  const env = await createWorkerEnv({ worktree: { enabled: true } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    // Native path: the adapter creates the worktree through ctx.worktrees.create on the worker agent.
    const nativeCalls: Array<{ repo: string; branch?: string }> = []
    let nativeReject = false
    provide(env.ctx, 'worktrees', {
      async create(agent: { id: string; session?: { readonly header?: { readonly cwd?: string } } }, request?: { name?: string; from?: string }) {
        if (nativeReject) throw Object.assign(new Error('host unsupported'), { code: 'WORKTREE_HOST_UNSUPPORTED' })
        nativeCalls.push({ repo: String(agent.session?.header?.cwd ?? ''), ...(request?.name === undefined ? {} : { branch: request.name }) })
        return { path: '/tmp/native-worker-wt', branch: request?.name ?? 'dsh-wt', baseCommit: 'a'.repeat(40), repositoryRoot: repo.repo }
      },
    })
    // FakeAdapter: for the native strategy it calls ctx.worktrees.create(agent, request)
    // exactly like the real DshAdapter and reports the created path + adapter label.
    let sessionSeq = 0
    const strategies: Array<string | undefined> = []
    env.fake.overrides.start = async (spec, ctx) => {
      strategies.push(ctx.worktreeStrategy)
      sessionSeq += 1
      const sessionId = `fake-native-session-${sessionSeq}`
      if (ctx.worktreeStrategy === 'dsh-worktrees') {
        // 2nd run hits nativeReject -> throw before any create, mirroring the adapter classification.

        const worktrees = env.ctx.get('worktrees') as { create(agent: unknown, request?: { name?: string; from?: string }): Promise<{ path: string }> }
        const runId = ctx.workerRunId.replace(/^wr_/, '').slice(0, 8)
        try {
          const created = await worktrees.create({ id: sessionId, session: { header: { cwd: ctx.worktree } } }, { name: spec.worktree?.branch ?? `worker-${runId}`, ...(spec.worktree?.base === undefined ? {} : { from: spec.worktree.base }) })
          return { externalId: sessionId, sessionId, worktree: created.path, worktreeAdapter: 'dsh-worktrees' }
        } catch (error) {
          // Mirror the real DshAdapter's classification of a native rejection.
          throw Object.assign(new Error('native worktree rejected'), { code: 'worktree_native_rejected', retryable: false, worktreeErrorCode: (error as { code?: string }).code })
        }
      }
      return { externalId: sessionId, sessionId, ...(ctx.worktree === undefined ? {} : { worktree: ctx.worktree }), ...(ctx.worktreeStrategy === 'worktree-adapter' ? { worktreeAdapter: 'worktree-adapter' as const } : {}) }
    }
    const run = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Native', repo: repo.repo })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(run.workerRunId)
    assert.equal(settled?.state, 'succeeded')
    assert.equal(settled?.worktree, '/tmp/native-worker-wt')
    assert.equal(settled?.worktreeAdapter, 'dsh-worktrees')
    // The adapter receives the repository as cwd and the dsh-worktrees strategy; it creates the worktree itself.
    assert.deepEqual(strategies, ['dsh-worktrees'])
    assert.equal(nativeCalls.length, 1)
    assert.equal(realpathSync(nativeCalls[0]?.repo ?? ''), realpathSync(repo.repo))
    assert.match(nativeCalls[0]?.branch ?? '', /^worker-/)

    // Native rejection (WORKTREE_HOST_UNSUPPORTED) degrades once to the WorktreeManager gap adapter.
    nativeReject = true
    const fallbackRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Fallback', repo: repo.repo })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const fallback = await env.workers.getRun(fallbackRun.workerRunId)
    assert.equal(fallback?.state, 'succeeded')
    assert.equal(fallback?.worktreeAdapter, 'worktree-adapter')
    assert.equal(fallback?.worktree?.startsWith(join(realpathSync(env.botsRoot), 'worktrees', 'repo', 'worker-')), true)
    assert.deepEqual(strategies, ['dsh-worktrees', 'dsh-worktrees', 'worktree-adapter'])
    assert.ok(env.logs.some(line => line.includes('worktree-native-fallback') && line.includes('code=worktree_native_rejected')))
    assert.throws(() => env.domain.table('worktrees' as never), /declares no table/)
  } finally {
    await env.dispose()
    repo.dispose()
  }
})

test('retryable failures back off and retry via the scheduler, then dead-letter on exhaustion; nonretryable fail immediately', async () => {
  const env = await createWorkerEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    let calls = 0
    env.fake.overrides.wait = () => {
      calls += 1
      if (calls === 1) {
        return { state: 'failed', error: { code: 'timeout', message: 'temporary timeout', retryable: true } }
      }
      return { state: 'succeeded', result: { status: 'succeeded', summary: 'retry worked' } }
    }
    const retryRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Retry me' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    let live = await env.workers.getRun(retryRun.workerRunId)
    assert.equal(live?.state, 'queued')
    assert.equal(live?.attempt, 1)
    assert.equal(live?.error?.code, 'timeout')
    const jobAfterFirst = jobs(env).find(job => job.workerRunId === retryRun.workerRunId)
    assert.equal(jobAfterFirst?.state, 'queued')
    assert.equal(jobAfterFirst?.runAt, env.clock.value + 2000)
    assert.equal(env.outbox().length, 0)
    env.clock.value += 1999
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal((await env.workers.getRun(retryRun.workerRunId))?.attempt, 1)
    env.clock.value += 1
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    live = await env.workers.getRun(retryRun.workerRunId)
    assert.equal(live?.state, 'succeeded')
    assert.equal(live?.attempt, 2)
    assert.equal(live?.result?.summary, 'retry worked')
    assert.equal(env.outbox().length, 1)

    // Exhausted retryable failure dead-letters with wake.
    let attempts = 0
    env.fake.overrides.wait = () => {
      attempts += 1
      return { state: 'failed', error: { code: 'timeout', message: 'always timeout', retryable: true } }
    }
    const deadRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Always fail' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    env.clock.value += 2000
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const dead = await env.workers.getRun(deadRun.workerRunId)
    assert.equal(dead?.state, 'dead')
    assert.equal(dead?.attempt, 2)
    assert.equal(dead?.error?.code, 'timeout')
    assert.equal(attempts, 2)
    assert.equal(jobs(env).find(job => job.workerRunId === deadRun.workerRunId)?.state, 'dead')
    assert.ok(env.outbox().some(row => row.idempotencyKey.includes(deadRun.workerRunId)))

    // Nonretryable failure fails on the first attempt.
    env.fake.overrides.wait = () => ({
      state: 'failed',
      error: { code: 'approval_rejected', message: 'approval denied', retryable: false },
    })
    const failedRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Approval fail' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const failed = await env.workers.getRun(failedRun.workerRunId)
    assert.equal(failed?.state, 'failed')
    assert.equal(failed?.attempt, 1)
    assert.equal(failed?.error?.code, 'approval_rejected')
    assert.equal(jobs(env).find(job => job.workerRunId === failedRun.workerRunId)?.state, 'dead')
    assert.equal(jobs(env).find(job => job.workerRunId === failedRun.workerRunId)?.attempts, 1)

    // Replaying a terminal run preserves its id, resets attempts, and uses worker_retry.
    env.fake.overrides.wait = () => ({ state: 'succeeded', result: { status: 'succeeded', summary: 'replayed ok' } })
    const replayed = await env.workers.retryRun(failedRun.workerRunId)
    assert.equal(replayed.workerRunId, failedRun.workerRunId)
    assert.equal(replayed.state, 'queued')
    assert.equal(replayed.attempt, 0)
    assert.equal(replayed.replayCount, 1)
    assert.equal(replayed.error, undefined)
    assert.equal(jobs(env).find(job => job.workerRunId === failedRun.workerRunId && job.kind === 'worker_retry')?.state, 'queued')
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const replaySettled = await env.workers.getRun(failedRun.workerRunId)
    assert.equal(replaySettled?.state, 'succeeded')
    assert.equal(replaySettled?.attempt, 1)
    assert.equal(replaySettled?.result?.summary, 'replayed ok')

    // Adapter start failure at execution time classifies and settles.
    env.fake.overrides.start = () => {
      throw new WorkerFailure('agent_unavailable', 'worker preset broke', false)
    }
    const startFail = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Start fail' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const failedStart = await env.workers.getRun(startFail.workerRunId)
    assert.equal(failedStart?.state, 'failed')
    assert.equal(failedStart?.error?.code, 'agent_unavailable')
    delete env.fake.overrides.start
  } finally {
    await env.dispose()
  }
})

test('WorkerSpec token cap is enforced against the DSH usage projection when a worker session has usage', async () => {
  const env = await createWorkerEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    const inside = {
      turns: 1, toolCalls: 0, inputTokens: 150, outputTokens: 0, cacheRead: 0, cacheWrite: 0, lastAssistantText: 'over budget',
    }
    env.fake.overrides.start = () => ({ externalId: 'sess-budget', sessionId: 'sess-budget' })
    env.fake.overrides.wait = () => ({ state: 'succeeded', result: { status: 'succeeded', summary: 'over budget' } })
    // The worker runner checks the usage projection cache keyed by worker session id.
    const fakeUsage = { peek: (sessionId: string) => sessionId === 'sess-budget' ? ({ state: inside }) as never : undefined }
    ;(env.workers as unknown as { deps: { usageProjection: unknown } }).deps.usageProjection = fakeUsage
    const run = await env.workers.startRun({
      botId: 'bot_1',
      issueId: 'ISS-1',
      goal: 'Too expensive',
      budgets: { maxTokens: 100 },
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(run.workerRunId)
    assert.equal(settled?.state, 'dead')
    assert.equal(settled?.error?.code, 'budget-exceeded')
    const wakeRow = env.outbox().find(row => row.idempotencyKey === `worker:${run.workerRunId}:settle`)
    assert.equal(wakeRow?.digestItem.kind, 'activity/budget-exceeded')
    assert.equal(wakeRow?.workerRunId, run.workerRunId)
  } finally {
    await env.dispose()
  }
})

test('stopRun cancels active and queued workers; sendRun steers active sessions and enforces ownership/state', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    await bindIssue(env, 'bot_1', 'ISS-1')
    let resolveWait!: (status: { state: 'canceled' | 'succeeded'; result?: { status: 'succeeded'; summary: string } }) => void
    const deferredWait = new Promise<{ state: 'canceled' | 'succeeded'; result?: { status: 'succeeded'; summary: string } }>((resolve) => { resolveWait = resolve })
    env.fake.overrides.wait = () => deferredWait
    env.fake.overrides.stop = (handle, reason) => {
      assert.equal(typeof handle.externalId, 'string')
      env.fake.stops[env.fake.stops.length - 1] = { handle, reason }
      resolveWait({ state: 'canceled' })
    }
    const activeRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Long task' })
    await env.scheduler.tick()
    await waitUntil(() => env.fake.waitCalls.length === 1)
    assert.equal((await env.workers.getRun(activeRun.workerRunId))?.state, 'running')

    // Send steering while active.
    const sent = await env.workers.sendRun('bot_1', activeRun.workerRunId, 'please hurry')
    assert.deepEqual(sent, { workerRunId: activeRun.workerRunId, accepted: true })
    assert.deepEqual(env.fake.sends[0]?.input, { kind: 'steer', text: 'please hurry' })
    await assert.rejects(env.workers.sendRun('bot_2', activeRun.workerRunId, 'hijack'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })
    await assert.rejects(env.workers.sendRun('bot_1', activeRun.workerRunId, ''), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.workers.requireOwnedRun('wr_missing', 'bot_1'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })

    // Active stop cancels the worker and its scheduler job.
    const stopping = await env.workers.stopRun('bot_1', activeRun.workerRunId, 'no longer needed')
    assert.equal(stopping.workerRunId, activeRun.workerRunId)
    assert.ok(env.fake.stops.some(entry => entry.reason === 'no longer needed'))
    await env.scheduler.whenIdle()
    const canceled = await env.workers.getRun(activeRun.workerRunId)
    assert.equal(canceled?.state, 'canceled')
    assert.equal(canceled?.error?.code, 'canceled')
    assert.equal(jobs(env).find(job => job.workerRunId === activeRun.workerRunId)?.state, 'canceled')
    const outboxCount = env.outbox().length
    assert.ok(env.outbox().some(row => row.idempotencyKey.includes(activeRun.workerRunId)))
    await assert.rejects(env.workers.sendRun('bot_1', activeRun.workerRunId, 'too late'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/locked')
      return true
    })

    // Queued stop cancels directly without adapter stop.
    env.fake.overrides.wait = () => ({ state: 'succeeded', result: { status: 'succeeded', summary: 'late' } })
    const queuedRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Never started' })
    const stoppedQueued = await env.workers.stopRun('bot_1', queuedRun.workerRunId)
    assert.equal(stoppedQueued.state, 'canceled')
    assert.equal(jobs(env).find(job => job.workerRunId === queuedRun.workerRunId)?.state, 'canceled')
    assert.equal(env.outbox().length, outboxCount + 1)

    // Adapter without send support returns locked.
    env.fake.sendSupported = false
    let resolveSecond!: (status: { state: 'canceled' }) => void
    const secondWait = new Promise<{ state: 'canceled' }>((resolve) => { resolveSecond = resolve })
    env.fake.overrides.wait = () => secondWait
    env.fake.overrides.stop = () => { resolveSecond({ state: 'canceled' }) }
    const noSendRun = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'No send' })
    await env.scheduler.tick()
    await waitUntil(() => env.fake.waitCalls.length === 2)
    await assert.rejects(env.workers.sendRun('bot_1', noSendRun.workerRunId, 'hi'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/locked')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'send-unsupported')
      return true
    })
    await env.workers.stopRun('bot_1', noSendRun.workerRunId)
    await env.scheduler.whenIdle()
  } finally {
    await env.dispose()
  }
})

test('reconcile attaches running workers by session id, settles terminal results, and requeues lost or interrupted runs', async () => {
  const env = await createWorkerEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')

    // Seed a crashed running run + stale running scheduler job.
    const now = env.clock.value
    const baseRun = {
      workerRunId: 'wr_recover_ok', issueId: 'ISS-1', botId: 'bot_1', hostId: 'local',
      adapter: 'dsh-session' as const, state: 'running' as const, attempt: 1, maxAttempts: 2,
      spec: { issueId: 'ISS-1', goal: 'Recover', adapter: 'dsh-session' as const },
      handle: { externalId: 'session-rec', sessionId: 'session-rec', worktree: '/tmp/wt' },
      createdAt: now - 100, updatedAt: now - 10, rev: 4,
    }
    await env.domain.table('worker_runs').put('wr_recover_ok', baseRun as never)
    await env.domain.table('scheduler_jobs').put('job_recover_ok', {
      jobId: 'job_recover_ok', kind: 'worker_start', botId: 'bot_1', issueId: 'ISS-1',
      workerRunId: 'wr_recover_ok', idempotencyKey: 'worker:wr_recover_ok:start', priority: 0,
      state: 'running', runAt: now - 100, attempts: 1, maxAttempts: 2,
      leaseOwner: 'dead_host', leaseUntil: now - 1, payload: '{"workerRunId":"wr_recover_ok"}',
      replayCount: 0, rev: 2, createdAt: now - 100, updatedAt: now - 10,
    } as never)
    env.fake.overrides.attach = (ref) => ({ externalId: ref.sessionId as string, sessionId: ref.sessionId, worktree: '/tmp/wt' })
    env.fake.overrides.status = () => ({ state: 'succeeded', detail: 'reconciled', result: { status: 'succeeded', summary: 'Recovered result' } })
    await env.workers.reconcile()
    const recovered = await env.workers.getRun('wr_recover_ok')
    assert.equal(recovered?.state, 'succeeded')
    assert.equal(recovered?.result?.summary, 'Recovered result')
    assert.equal(jobs(env).find(job => job.jobId === 'job_recover_ok')?.state, 'done')
    assert.ok(env.outbox().some(row => row.idempotencyKey === 'worker:wr_recover_ok:settle'))
    assert.deepEqual(env.fake.attachCalls[0], { sessionId: 'session-rec', workerId: 'session-rec' })

    // Attach fails -> requeue with a worker_retry job.
    env.fake.overrides.attach = () => undefined
    await env.domain.table('worker_runs').put('wr_lost', {
      ...baseRun, workerRunId: 'wr_lost', handle: { externalId: 'session-lost', sessionId: 'session-lost' },
      createdAt: now - 50, updatedAt: now - 5, rev: 2,
    } as never)
    await env.workers.reconcile()
    const lost = await env.workers.getRun('wr_lost')
    assert.equal(lost?.state, 'queued')
    assert.equal(lost?.error?.code, 'worker_session_lost')
    const retryJob = jobs(env).find(job => job.workerRunId === 'wr_lost')
    assert.equal(retryJob?.kind, 'worker_retry')
    assert.equal(retryJob?.state, 'queued')
    assert.equal(retryJob?.maxAttempts, 1)

    // Failed retryable at max attempts -> dead + wake.
    env.fake.overrides.attach = (ref) => ({ externalId: ref.sessionId as string, sessionId: ref.sessionId })
    env.fake.overrides.status = () => ({ state: 'failed', error: { code: 'timeout', message: 'still dead', retryable: true } })
    await env.domain.table('worker_runs').put('wr_exhausted', {
      ...baseRun, workerRunId: 'wr_exhausted', attempt: 2, maxAttempts: 2,
      createdAt: now - 20, updatedAt: now - 2, rev: 3,
    } as never)
    await env.workers.reconcile()
    const exhausted = await env.workers.getRun('wr_exhausted')
    assert.equal(exhausted?.state, 'dead')
    assert.equal(exhausted?.error?.code, 'timeout')
    assert.ok(env.outbox().some(row => row.idempotencyKey === 'worker:wr_exhausted:settle'))

    // Queued run without an active scheduler job gets a worker_retry job.
    env.fake.overrides.status = () => ({ state: 'running' })
    await env.domain.table('worker_runs').put('wr_queued', {
      ...baseRun, workerRunId: 'wr_queued', state: 'queued', attempt: 1, maxAttempts: 2, handle: undefined,
      createdAt: now - 10, updatedAt: now - 1, rev: 2,
    } as never)
    await env.workers.reconcile()
    const queued = await env.workers.getRun('wr_queued')
    assert.equal(queued?.state, 'queued')
    const queuedJob = jobs(env).find(job => job.workerRunId === 'wr_queued')
    assert.equal(queuedJob?.kind, 'worker_retry')
    assert.equal(queuedJob?.state, 'queued')

    // Detached running status is treated as interrupted and retried.
    env.fake.overrides.attach = (ref) => ({ externalId: ref.sessionId as string, sessionId: ref.sessionId })
    env.fake.overrides.status = () => ({ state: 'running', detail: 'reconciled' })
    await env.domain.table('worker_runs').put('wr_interrupted', {
      ...baseRun, workerRunId: 'wr_interrupted', attempt: 1, maxAttempts: 2,
      handle: { externalId: 'session-int', sessionId: 'session-int' },
      createdAt: now - 5, updatedAt: now - 1, rev: 2,
    } as never)
    await env.workers.reconcile()
    const interrupted = await env.workers.getRun('wr_interrupted')
    assert.equal(interrupted?.state, 'queued')
    assert.equal(interrupted?.error?.code, 'interrupted')
  } finally {
    await env.dispose()
  }
})

test('scheduler capacity gates concurrent worker jobs and archive cancels queued runs', async () => {
  const env = await createWorkerEnv({ scheduler: { maxConcurrentWorkersPerHost: 1, maxConcurrentWorkersPerBot: 2 } })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    const resolvers: Array<(status: { state: 'succeeded'; result: { status: 'succeeded'; summary: string } }) => void> = []
    env.fake.overrides.wait = () => new Promise((resolve) => { resolvers.push(resolve) })
    const first = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'First' })
    env.clock.value += 1
    const second = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Second' })
    await env.scheduler.tick()
    await waitUntil(() => resolvers.length === 1)
    assert.equal((await env.workers.getRun(first.workerRunId))?.state, 'running')
    assert.equal((await env.workers.getRun(second.workerRunId))?.state, 'queued')
    resolvers[0]?.({ state: 'succeeded', result: { status: 'succeeded', summary: 'first done' } })
    await env.scheduler.whenIdle()
    await env.scheduler.tick()
    await waitUntil(() => resolvers.length === 2)
    assert.equal((await env.workers.getRun(second.workerRunId))?.state, 'running')
    resolvers[1]?.({ state: 'succeeded', result: { status: 'succeeded', summary: 'second done' } })
    await env.scheduler.whenIdle()
    assert.equal((await env.workers.getRun(first.workerRunId))?.state, 'succeeded')
    assert.equal((await env.workers.getRun(second.workerRunId))?.state, 'succeeded')

    env.fake.overrides.wait = () => ({ state: 'succeeded', result: { status: 'succeeded', summary: 'x' } })
    const queued = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Archive' })
    const changed = await env.workers.handleBotArchivedInDomain(env.domain, 'bot_1', env.clock.value)
    assert.equal(changed, 1)
    const archivedRun = await env.workers.getRun(queued.workerRunId)
    assert.equal(archivedRun?.state, 'canceled')
    assert.equal(archivedRun?.error?.code, 'bot-archived')
  } finally {
    await env.dispose()
  }
})

test('usage collector resolves worker session attribution to the owning Bot, issue, and WorkerRun', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    const run = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Usage' })
    await env.domain.table('worker_runs').put(run.workerRunId, {
      ...run, state: 'running', handle: { externalId: 'session-worker-usage', sessionId: 'session-worker-usage' },
    } as never)
    const mapped = await env.workers.resolveWorkerSession('session-worker-usage')
    assert.deepEqual(mapped, { botId: 'bot_1', issueId: 'ISS-1', workerRunId: run.workerRunId })
    let state: DshBotsUsageState = {
      turns: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0,
    }
    const handle: UsageProjectionHandle = { stateOf: () => state, dispose() {} }
    const collector = new DshBotsUsageCollector(env.ctx, {
      store: env.store,
      registration: Promise.resolve(handle),
      now: () => env.clock.value,
      resolveWorkerSession: (sessionId) => env.workers.resolveWorkerSession(sessionId),
    })
    await collector.ready()
    state = {
      turns: 1, toolCalls: 2, inputTokens: 120, outputTokens: 30, cacheRead: 10, cacheWrite: 4,
      lastAssistantText: 'Worker finished',
    }
    const emitter = env.ctx as unknown as { emit(name: string, ...args: unknown[]): void }
    emitter.emit('session/event', { id: 'session-worker-usage' }, {
      type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, time: 2222,
    })
    await collector.whenCaptured()
    collector.dispose()
    assert.deepEqual(collector.previewOf('session-worker-usage'), { text: 'Worker finished', at: 2222 })
    assert.equal(collector.peek('session-worker-usage')?.state.inputTokens, 120)
  } finally {
    await env.dispose()
  }
})

test('dshBots listWorkerRuns reads real worker_runs rows with Bot and issue filters', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    await bindIssue(env, 'bot_1', 'ISS-1')
    await bindIssue(env, 'bot_1', 'ISS-2')
    await bindIssue(env, 'bot_2', 'ISS-3')
    const runA = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'A' })
    env.clock.value += 1
    const runB = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-2', goal: 'B' })
    env.clock.value += 1
    const runC = await env.workers.startRun({ botId: 'bot_2', issueId: 'ISS-3', goal: 'C' })
    const service = new BotAdminService(env.ctx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: { isAvailable: () => false },
    })
    const all = await service.listWorkerRuns()
    assert.equal(all.length, 3)
    assert.deepEqual(new Set(all.map(row => row.workerRunId)), new Set([runA.workerRunId, runB.workerRunId, runC.workerRunId]))
    assert.equal(all[0]?.status, 'queued')
    assert.equal(all[0]?.adapter, 'dsh-session')
    assert.equal(all[0]?.maxAttempts, 6)
    const bot1 = await service.listWorkerRuns({ botId: 'bot_1' })
    assert.equal(bot1.length, 2)
    const issueFiltered = await service.listWorkerRuns({ issueId: 'ISS-2' })
    assert.equal(issueFiltered.length, 1)
    assert.equal(issueFiltered[0]?.workerRunId, runB.workerRunId)
  } finally {
    await env.dispose()
  }
})


test('settlement writes §2.2 worker_runs fields (status mirror, summary, prUrl) and fires observeWorkerTerminal', async () => {
  const terminals: Array<Record<string, unknown>> = []
  const env = await createWorkerEnv({
    projection: {
      async observeWorkerTerminal(input: Record<string, unknown>) {
        terminals.push(input)
      },
    },
  })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    env.fake.overrides.wait = () => ({
      state: 'succeeded',
      result: {
        status: 'succeeded',
        summary: 'done: https://example.invalid/pr/9',
        evidence: [{ kind: 'command', ref: 'pnpm test' }],
        links: [{ kind: 'pr', value: 'https://example.invalid/pr/9' }],
      },
    })
    const run = await env.workers.startRun({ botId: 'bot_1', issueId: 'ISS-1', goal: 'Settle fields' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(run.workerRunId)
    assert.equal(settled?.state, 'succeeded')
    assert.equal(settled?.status, 'succeeded')
    assert.equal(settled?.summary, 'done: https://example.invalid/pr/9')
    assert.equal(settled?.prUrl, 'https://example.invalid/pr/9')
    assert.equal(settled?.maxAttempts, 6)
    assert.equal(typeof settled?.startedAt, 'number')
    assert.equal(typeof settled?.finishedAt, 'number')
    assert.equal(typeof settled?.rev, 'number')
    // The worker_runs row carries the projection-derived status mirror and bounded PR link.
    const raw = env.domain.table('worker_runs').get(run.workerRunId) as unknown as Record<string, unknown>
    assert.equal(raw.status, 'succeeded')
    assert.equal(raw.prUrl, 'https://example.invalid/pr/9')
    assert.equal(raw.summary, 'done: https://example.invalid/pr/9')
    assert.equal(typeof raw.sessionId, 'string')
    // TaskProjection wiring: settlement calls observeWorkerTerminal with bounded summary/evidence/links.
    assert.equal(terminals.length, 1)
    assert.equal(terminals[0]?.workerRunId, run.workerRunId)
    assert.equal(terminals[0]?.status, 'succeeded')
    assert.equal(typeof terminals[0]?.summary, 'string')
    assert.ok(Array.isArray(terminals[0]?.links))
  } finally {
    await env.dispose()
  }
})
