import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ActivitySidecarRecord, ActivityUsageRecord } from '../src/host/activity.ts'
import type { SchedulerJobRecord } from '../src/host/scheduler.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { DshBotsUsageCollector, type DshBotsUsageState, type UsageProjectionHandle } from '../src/host/usage.ts'
import { WorkerFailure } from '../src/host/worker-types.ts'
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

test('startRun validates request bounds, Bot/Activity ownership, and adapter availability', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const activity = await env.registerActivity({}, 'bot_1')
    const other = await env.registerActivity({}, 'bot_2')

    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: activity.activityId, goal: '',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: activity.activityId, goal: 'x'.repeat(3000),
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'too-large')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: other.activityId, goal: 'Do it',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: activity.activityId, goal: 'Do it', adapter: 'bogus' as never,
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: activity.activityId, goal: 'Do it', adapter: 'orca-orcad',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'agent_unavailable')
      return true
    })
    // Detect returning unavailable prevents creating a WorkerRun.
    env.fake.overrides.detect = () => ({ available: false, detail: 'preset-missing:matter-worker' })
    await assert.rejects(env.workers.startRun({
      botId: 'bot_1', activityId: activity.activityId, goal: 'Do it',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'agent_unavailable')
      assert.equal((error as { details?: { adapter?: string } }).details?.adapter, 'dsh-session')
      return true
    })
    assert.equal(env.runs().length, 0)
    delete env.fake.overrides.detect

    // Missing activity id resolves the newest active Activity of the Bot.
    env.clock.value += 5
    const newer = await env.registerActivity({ title: 'Newest' }, 'bot_1')
    const created = await env.workers.startRun({ botId: 'bot_1', goal: 'Default activity' })
    assert.equal(created.activityId, newer.activityId)
    assert.equal(created.adapter, 'dsh-session')
    assert.equal(created.state, 'queued')

    // Archived Bot cannot create workers.
    await env.domain.table('bots').put('bot_arch', {
      id: 'bot_arch', hostId: 'local', name: 'Arch', folder: 'arch', homeDir: join(env.botsRoot, 'arch'),
      agentPreset: 'matter', homeSessionState: 'ready', homeSessionId: 'session-home-bot_arch',
      whoCanAsk: [], paused: false, archivedAt: 1, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    await assert.rejects(env.workers.startRun({ botId: 'bot_arch', activityId: activity.activityId, goal: 'x' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('worker_start runs the fake adapter end-to-end and settles idempotently without changing the Activity main state', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const before = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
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
      activityId: activity.activityId,
      goal: 'Implement X',
      instructions: 'Run tests',
      acceptance: 'All green',
      model: { provider: 'p', model: 'm', reasoningEffort: 'high' },
      budgets: { maxTokens: 100_000 },
    })
    assert.equal(run.state, 'queued')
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

    const after = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    assert.equal(after.status, before.status)
    assert.equal(after.rev, before.rev)
    assert.equal(after.blocker, before.blocker)

    const kinds = env.events().map(event => event.kind)
    assert.equal(kinds.filter(kind => kind === 'worker/started').length, 1)
    assert.equal(kinds.filter(kind => kind === 'worker/settled').length, 1)
    assert.equal(kinds.filter(kind => kind === 'activity/wake-owed').length, 1)
    assert.equal(env.outbox().length, 1)
    const wakeRow = env.outbox()[0]
    assert.equal(wakeRow?.idempotencyKey, `activity:${activity.activityId}:worker:${run.workerRunId}:settle`)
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
      activityId: activity.activityId,
      workerRunId: run.workerRunId,
      idempotencyKey: 'dup-worker-start',
      payload: { workerRunId: run.workerRunId },
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal(env.events().filter(event => event.kind === 'worker/settled').length, 1)
    assert.equal(env.outbox().length, 1)
    const again = await env.wake.enqueue({
      botId: 'bot_1',
      activityId: activity.activityId,
      kind: 'worker-settled',
      idempotencyKey: `activity:${activity.activityId}:worker:${run.workerRunId}:settle`,
      digestItem: { kind: 'worker/settled', fact: 'dup' },
    })
    assert.equal(again.created, false)
    assert.equal((await env.workers.getRun(run.workerRunId))?.state, 'succeeded')
    assert.equal(duplicate.created, true)
    const stopped = await env.workers.stopRun('bot_1', run.workerRunId, 'late stop')
    assert.equal(stopped.state, 'succeeded')
    assert.equal(env.events().filter(event => event.kind === 'worker/settled').length, 1)
  } finally {
    await env.dispose()
  }
})

test('startRun creates a managed worktree before adapter start and passes it as the worker cwd', async () => {
  const repo = makeRepo()
  const env = await createWorkerEnv({ worktree: { enabled: true } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const run = await env.workers.startRun({
      botId: 'bot_1',
      activityId: activity.activityId,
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
    assert.equal(settled?.handle?.worktree, realCwd)
    assert.ok(settled?.worktreeId?.includes('::'))
    const rows = [...env.domain.table('worktrees').entries()].map(([, row]) => row as Record<string, unknown>)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.ownerBotId, 'bot_1')
    assert.equal(rows[0]?.ownerActivityId, activity.activityId)
    assert.equal(rows[0]?.workerRunId, run.workerRunId)
    assert.equal(rows[0]?.state, 'active')
    const links = await env.activity.listLinks(activity.activityId)
    assert.ok(links.some(link => link.kind === 'file' && link.value === realCwd))
    assert.equal(realpathSync(repo.repo).length > 0, true)
  } finally {
    await env.dispose()
    repo.dispose()
  }
})

test('retryable failures back off and retry via the scheduler, then dead-letter on exhaustion; nonretryable fail immediately', async () => {
  const env = await createWorkerEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    let calls = 0
    env.fake.overrides.wait = () => {
      calls += 1
      if (calls === 1) {
        return { state: 'failed', error: { code: 'timeout', message: 'temporary timeout', retryable: true } }
      }
      return { state: 'succeeded', result: { status: 'succeeded', summary: 'retry worked' } }
    }
    const retryRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Retry me' })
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
    assert.ok(env.events().some(event => event.kind === 'worker/failed' && event.mail === 'none'))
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
    assert.equal(env.events().filter(event => event.kind === 'worker/started').length, 2)
    assert.equal(env.outbox().length, 1)

    // Exhausted retryable failure dead-letters with wake.
    let attempts = 0
    env.fake.overrides.wait = () => {
      attempts += 1
      return { state: 'failed', error: { code: 'timeout', message: 'always timeout', retryable: true } }
    }
    const deadRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Always fail' })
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
    assert.ok(env.events().some(event => event.kind === 'worker/dead' && event.activityId === activity.activityId))
    assert.ok(env.outbox().some(row => row.idempotencyKey.includes(deadRun.workerRunId)))

    // Nonretryable failure fails on the first attempt.
    env.fake.overrides.wait = () => ({
      state: 'failed',
      error: { code: 'approval_rejected', message: 'approval denied', retryable: false },
    })
    const failedRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Approval fail' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const failed = await env.workers.getRun(failedRun.workerRunId)
    assert.equal(failed?.state, 'failed')
    assert.equal(failed?.attempt, 1)
    assert.equal(failed?.error?.code, 'approval_rejected')
    assert.equal(jobs(env).find(job => job.workerRunId === failedRun.workerRunId)?.state, 'dead')
    assert.equal(jobs(env).find(job => job.workerRunId === failedRun.workerRunId)?.attempts, 1)
    assert.ok(env.events().some(event => event.kind === 'worker/failed' && event.activityId === activity.activityId && String(event.summary).includes('code=approval_rejected')))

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
    const startFail = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Start fail' })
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

test('budget caps from the Activity sidecar and WorkerSpec budgets stop workers and dead-letter with wake', async () => {
  const env = await createWorkerEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const current = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    await env.domain.table('activity_sidecar').put(activity.activityId, { ...current, budget: { maxTokens: 100 } } as never)
    const before = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    await env.activity.appendUsage({
      activityId: activity.activityId,
      botId: 'bot_1',
      sessionId: 'session-home-bot_1',
      at: env.clock.value,
      input: 150,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      toolCalls: 0,
    })

    const budgetRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Too expensive' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const dead = await env.workers.getRun(budgetRun.workerRunId)
    assert.equal(dead?.state, 'dead')
    assert.equal(dead?.error?.code, 'budget-exceeded')
    assert.equal(env.fake.starts.length, 0, 'pre-run budget stops before adapter start')
    assert.equal(jobs(env).find(job => job.workerRunId === budgetRun.workerRunId)?.state, 'dead')
    assert.equal(jobs(env).find(job => job.workerRunId === budgetRun.workerRunId)?.lastError, 'budget-exceeded')
    assert.equal(env.metrics.get('scheduler_jobs_dead', { reason: 'budget-exceeded' }), 1)
    assert.ok(env.events().some(event => event.kind === 'activity/budget-exceeded'))
    const wakeRow = env.outbox().find(row => row.idempotencyKey === `activity:${activity.activityId}:worker:${budgetRun.workerRunId}:settle`)
    assert.equal(wakeRow?.digestItem.kind, 'activity/budget-exceeded')
    const after = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    assert.equal(after.status, before.status)
    assert.equal(after.rev, before.rev)

    // WorkerSpec budget is intersected even when the Activity has no budget.
    const plainActivity = await env.registerActivity({ title: 'Plain' })
    await env.activity.appendUsage({
      activityId: plainActivity.activityId,
      botId: 'bot_1',
      at: env.clock.value,
      input: 50,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      toolCalls: 0,
    })
    const specBudgetRun = await env.workers.startRun({
      botId: 'bot_1',
      activityId: plainActivity.activityId,
      goal: 'Spec budget',
      budgets: { maxTokens: 40 },
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const specDead = await env.workers.getRun(specBudgetRun.workerRunId)
    assert.equal(specDead?.state, 'dead')
    assert.equal(specDead?.error?.code, 'budget-exceeded')
    assert.equal(jobs(env).find(job => job.workerRunId === specBudgetRun.workerRunId)?.state, 'dead')

    // Post-run budget crossing: adapter reports success after adding usage over the cap.
    const runActivity = await env.registerActivity({ title: 'Run budget' })
    const runCurrent = env.domain.table('activity_sidecar').get(runActivity.activityId) as unknown as ActivitySidecarRecord
    await env.domain.table('activity_sidecar').put(runActivity.activityId, { ...runCurrent, budget: { maxTokens: 100 } } as never)
    env.fake.overrides.wait = async () => {
      await env.activity.appendUsage({
        activityId: runActivity.activityId,
        botId: 'bot_1',
        at: env.clock.value,
        input: 200,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        toolCalls: 0,
      })
      return { state: 'succeeded', result: { status: 'succeeded', summary: 'should still be dead' } }
    }
    const postRun = await env.workers.startRun({ botId: 'bot_1', activityId: runActivity.activityId, goal: 'Cross budget' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const postDead = await env.workers.getRun(postRun.workerRunId)
    assert.equal(postDead?.state, 'dead')
    assert.equal(postDead?.error?.code, 'budget-exceeded')
    delete env.fake.overrides.wait
  } finally {
    await env.dispose()
  }
})

test('stopRun cancels active and queued workers; sendRun steers active sessions and enforces ownership/state', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const activity = await env.registerActivity()
    let resolveWait!: (status: { state: 'canceled' | 'succeeded'; result?: { status: 'succeeded'; summary: string } }) => void
    const deferredWait = new Promise<{ state: 'canceled' | 'succeeded'; result?: { status: 'succeeded'; summary: string } }>((resolve) => { resolveWait = resolve })
    env.fake.overrides.wait = () => deferredWait
    env.fake.overrides.stop = (handle, reason) => {
      assert.equal(typeof handle.externalId, 'string')
      env.fake.stops[env.fake.stops.length - 1] = { handle, reason }
      resolveWait({ state: 'canceled' })
    }
    const activeRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Long task' })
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
    assert.ok(env.events().some(event => event.kind === 'worker/failed' && event.activityId === activity.activityId))
    const outboxCount = env.outbox().length
    assert.ok(env.outbox().some(row => row.idempotencyKey.includes(activeRun.workerRunId)))
    await assert.rejects(env.workers.sendRun('bot_1', activeRun.workerRunId, 'too late'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/locked')
      return true
    })

    // Queued stop cancels directly without adapter stop.
    env.fake.overrides.wait = () => ({ state: 'succeeded', result: { status: 'succeeded', summary: 'late' } })
    const queuedRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Never started' })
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
    const noSendRun = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'No send' })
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
    const activity = await env.registerActivity()

    // Seed a crashed running run + stale running scheduler job.
    const now = env.clock.value
    const baseRun = {
      workerRunId: 'wr_recover_ok', activityId: activity.activityId, botId: 'bot_1', hostId: 'local',
      adapter: 'dsh-session' as const, state: 'running' as const, attempt: 1, maxAttempts: 2,
      spec: { activityId: activity.activityId, goal: 'Recover', adapter: 'dsh-session' as const },
      handle: { externalId: 'session-rec', sessionId: 'session-rec', worktree: '/tmp/wt' },
      createdAt: now - 100, updatedAt: now - 10, rev: 4,
    }
    await env.domain.table('worker_runs').put('wr_recover_ok', baseRun as never)
    await env.domain.table('scheduler_jobs').put('job_recover_ok', {
      jobId: 'job_recover_ok', kind: 'worker_start', botId: 'bot_1', activityId: activity.activityId,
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
    assert.ok(env.events().some(event => event.kind === 'worker/settled' && String(event.summary).includes('Recovered result')))
    assert.ok(env.outbox().some(row => row.idempotencyKey === `activity:${activity.activityId}:worker:wr_recover_ok:settle`))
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

    // Failed retryable at max attempts -> dead + event + wake.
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
    assert.ok(env.events().some(event => event.kind === 'worker/dead' && event.activityId === activity.activityId))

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
    const activity = await env.registerActivity()
    const resolvers: Array<(status: { state: 'succeeded'; result: { status: 'succeeded'; summary: string } }) => void> = []
    env.fake.overrides.wait = () => new Promise((resolve) => { resolvers.push(resolve) })
    const first = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'First' })
    env.clock.value += 1
    const second = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Second' })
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
    const queued = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Archive' })
    const changed = await env.workers.handleBotArchivedInDomain(env.domain, 'bot_1', env.clock.value)
    assert.equal(changed, 1)
    const archivedRun = await env.workers.getRun(queued.workerRunId)
    assert.equal(archivedRun?.state, 'canceled')
    assert.equal(archivedRun?.error?.code, 'bot-archived')
  } finally {
    await env.dispose()
  }
})

test('usage collector attributes worker session usage to the owning Bot, Activity, and WorkerRun', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const run = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'Usage' })
    await env.domain.table('worker_runs').put(run.workerRunId, {
      ...run, state: 'running', handle: { externalId: 'session-worker-usage', sessionId: 'session-worker-usage' },
    } as never)
    const mapped = await env.workers.resolveWorkerSession('session-worker-usage')
    assert.deepEqual(mapped, { botId: 'bot_1', activityId: activity.activityId, workerRunId: run.workerRunId })
    let state: DshBotsUsageState = {
      turns: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0,
    }
    const handle: UsageProjectionHandle = { stateOf: () => state, dispose() {} }
    const collector = new DshBotsUsageCollector(env.ctx, {
      activity: env.activity,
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
    const rows = (await env.activity.listUsage({ botId: 'bot_1' }))
      .filter(row => row.sessionId === 'session-worker-usage')
    assert.equal(rows.length, 1)
    const usage = rows[0] as ActivityUsageRecord
    assert.equal(usage.activityId, activity.activityId)
    assert.equal(usage.workerRunId, run.workerRunId)
    assert.equal(usage.botId, 'bot_1')
    assert.equal(usage.turnId, 'turn:1')
    assert.equal(usage.input, 120)
    assert.equal(usage.output, 30)
    assert.equal(usage.cacheRead, 10)
    assert.equal(usage.cacheWrite, 4)
    assert.deepEqual(collector.previewOf('session-worker-usage'), { text: 'Worker finished', at: 2222 })
  } finally {
    await env.dispose()
  }
})

test('dshBots listWorkerRuns reads real worker_runs rows with Bot and Activity filters', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const first = await env.registerActivity({}, 'bot_1')
    const second = await env.registerActivity({}, 'bot_1')
    const other = await env.registerActivity({}, 'bot_2')
    const runA = await env.workers.startRun({ botId: 'bot_1', activityId: first.activityId, goal: 'A' })
    env.clock.value += 1
    const runB = await env.workers.startRun({ botId: 'bot_1', activityId: second.activityId, goal: 'B' })
    env.clock.value += 1
    const runC = await env.workers.startRun({ botId: 'bot_2', activityId: other.activityId, goal: 'C' })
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
    const activityFiltered = await service.listWorkerRuns({ activityId: second.activityId })
    assert.equal(activityFiltered.length, 1)
    assert.equal(activityFiltered[0]?.workerRunId, runB.workerRunId)
  } finally {
    await env.dispose()
  }
})
