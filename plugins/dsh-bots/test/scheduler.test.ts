import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { BotScheduler, SchedulerJobError } from '../src/host/scheduler.ts'
import type { SchedulerJobRecord } from '../src/host/scheduler.ts'
import { BotsMetrics } from '../src/host/metrics.ts'
import type { BotsLogger } from '../src/host/metrics.ts'
import type { ActivitySidecarRecord } from '../src/host/activity.ts'
import { createWakeEnv } from './wake-support.ts'
import { settle } from './support.ts'

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => { resolve = res })
  return { promise, resolve }
}

function events(env: Awaited<ReturnType<typeof createWakeEnv>>): readonly Record<string, unknown>[] {
  return [...env.domain.table('activity_events').entries()].map(([, row]) => row)
}

function jobs(env: Awaited<ReturnType<typeof createWakeEnv>>): readonly SchedulerJobRecord[] {
  return [...env.domain.table('scheduler_jobs').entries()].map(([, row]) => row as unknown as SchedulerJobRecord)
}

function collectChanged(env: Awaited<ReturnType<typeof createWakeEnv>>): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = []
  ;(env.ctx as unknown as { on(name: string, listener: (payload: Record<string, unknown>) => void): void })
    .on('dshBots/changed', payload => { seen.push(payload) })
  return seen
}

async function setSidecarBudget(
  env: Awaited<ReturnType<typeof createWakeEnv>>,
  activityId: string,
  budget: { readonly maxTokens?: number; readonly maxCostMicros?: number },
): Promise<ActivitySidecarRecord> {
  const current = env.domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord
  const next: ActivitySidecarRecord = { ...current, budget }
  await env.domain.table('activity_sidecar').put(activityId, next as never)
  return next
}

test('submitJob dedupes idempotencyKey and validates kind, payload size, and dependencies', async () => {
  const env = await createWakeEnv()
  try {
    const first = await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      idempotencyKey: 'job-key-1',
      priority: 2,
      payload: { task: 'cleanup', secret: 'PAYLOAD_SECRET' },
    })
    assert.equal(first.created, true)
    assert.equal(first.job.state, 'queued')
    assert.equal(first.job.attempts, 0)
    assert.equal(first.job.maxAttempts, 6)
    assert.equal(first.job.priority, 2)
    assert.equal(typeof first.job.payload, 'string')

    const duplicate = await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      idempotencyKey: 'job-key-1',
    })
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.job.jobId, first.job.jobId)
    assert.equal(jobs(env).length, 1)
    assert.equal((await env.scheduler.getJob(first.job.jobId))?.jobId, first.job.jobId)
    assert.equal((await env.scheduler.listJobs({ botId: 'bot_1' })).length, 1)
    assert.equal(env.metrics.get('scheduler_queue_depth'), 1)
    assert.equal(env.logs.some(line => line.includes('PAYLOAD_SECRET')), false)

    await assert.rejects(env.scheduler.submitJob({
      kind: 'bogus' as never,
      botId: 'bot_1',
      idempotencyKey: 'job-bad-kind',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
    await assert.rejects(env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      idempotencyKey: 'job-big-payload',
      payload: 'x'.repeat(5000),
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'too-large')
      return true
    })
    await assert.rejects(env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      idempotencyKey: 'job-bad-max',
      maxAttempts: 0,
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('scheduler claims by priority and createdAt within host and per-Bot worker capacity', async () => {
  const env = await createWakeEnv({ scheduler: { maxConcurrentWorkersPerHost: 1, maxConcurrentWorkersPerBot: 2 } })
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const gates = new Map<string, ReturnType<typeof deferred>>()
    const invocations: string[] = []
    env.scheduler.registerHandler('worker_start', async (job) => {
      invocations.push(job.idempotencyKey)
      const gate = deferred()
      gates.set(job.idempotencyKey, gate)
      await gate.promise
    })
    const jobA = (await env.scheduler.submitJob({
      kind: 'worker_start', botId: 'bot_1', idempotencyKey: 'A', priority: 1,
    })).job
    env.clock.value += 10
    const jobB = (await env.scheduler.submitJob({
      kind: 'worker_start', botId: 'bot_1', idempotencyKey: 'B', priority: 5,
    })).job
    env.clock.value += 10
    const jobC = (await env.scheduler.submitJob({
      kind: 'worker_start', botId: 'bot_2', idempotencyKey: 'C', priority: 3,
    })).job

    // Host capacity 1: only the highest-priority job claims and runs.
    await env.scheduler.tick()
    const started = deferred()
    const waitFor = async (key: string): Promise<void> => {
      while (!gates.has(key)) await new Promise(resolve => setTimeout(resolve, 1))
    }
    await waitFor('B')
    assert.deepEqual(invocations, ['B'])
    let live = await env.scheduler.getJob(jobB.jobId)
    assert.equal(live?.state, 'running')
    assert.equal(live?.attempts, 1)
    assert.equal(live?.leaseOwner, 'sched_test_1')
    assert.equal(live?.leaseUntil, env.clock.value + 30_000)
    assert.equal((await env.scheduler.getJob(jobA.jobId))?.state, 'queued')
    assert.equal((await env.scheduler.getJob(jobC.jobId))?.state, 'queued')
    assert.equal(env.metrics.get('scheduler_queue_depth'), 2)

    gates.get('B')?.resolve()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(jobB.jobId))?.state, 'done')
    await env.scheduler.tick()
    await waitFor('C')
    assert.deepEqual(invocations, ['B', 'C'])
    gates.get('C')?.resolve()
    await env.scheduler.whenIdle()
    await env.scheduler.tick()
    await waitFor('A')
    assert.deepEqual(invocations, ['B', 'C', 'A'])
    gates.get('A')?.resolve()
    await env.scheduler.whenIdle()
    for (const job of [jobA, jobB, jobC]) {
      assert.equal((await env.scheduler.getJob(job.jobId))?.state, 'done')
    }
    assert.equal(env.metrics.get('scheduler_queue_depth'), 0)
    void started
  } finally {
    await env.dispose()
  }

  // Per-Bot capacity 1 blocks a second job for the same Bot but lets another Bot run.
  const perBotEnv = await createWakeEnv({ scheduler: { maxConcurrentWorkersPerHost: 4, maxConcurrentWorkersPerBot: 1 } })
  try {
    await perBotEnv.seedBot('bot_1')
    await perBotEnv.seedBot('bot_2')
    const gates = new Map<string, ReturnType<typeof deferred>>()
    perBotEnv.scheduler.registerHandler('worker_retry', async (job) => {
      const gate = deferred()
      gates.set(job.idempotencyKey, gate)
      await gate.promise
    })
    await perBotEnv.scheduler.submitJob({ kind: 'worker_retry', botId: 'bot_1', idempotencyKey: 'b1-a', priority: 9 })
    await perBotEnv.scheduler.submitJob({ kind: 'worker_retry', botId: 'bot_1', idempotencyKey: 'b1-b', priority: 8 })
    await perBotEnv.scheduler.submitJob({ kind: 'worker_retry', botId: 'bot_2', idempotencyKey: 'b2-a', priority: 1 })
    await perBotEnv.scheduler.tick()
    const waitFor = async (key: string): Promise<void> => {
      while (!gates.has(key)) await new Promise(resolve => setTimeout(resolve, 1))
    }
    await waitFor('b1-a')
    await waitFor('b2-a')
    assert.equal(gates.has('b1-b'), false)
    assert.equal((await perBotEnv.scheduler.listJobs({ state: 'running' })).length, 2)
    gates.get('b1-a')?.resolve()
    gates.get('b2-a')?.resolve()
    await perBotEnv.scheduler.whenIdle()
    await perBotEnv.scheduler.tick()
    await waitFor('b1-b')
    gates.get('b1-b')?.resolve()
    await perBotEnv.scheduler.whenIdle()
    assert.equal((await perBotEnv.scheduler.listJobs({ state: 'done' })).length, 3)
  } finally {
    await perBotEnv.dispose()
  }
})

test('scheduler defers jobs until all dependsOn jobs are done', async () => {
  const env = await createWakeEnv()
  try {
    const order: string[] = []
    const depGate = deferred()
    env.scheduler.registerHandler('cleanup', async (job) => {
      order.push(job.idempotencyKey)
      if (job.idempotencyKey === 'dep') await depGate.promise
    })
    const dep = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'dep', priority: 1,
    })).job
    const child = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'child', priority: 99, dependsOn: [dep.jobId],
    })).job
    const blocked = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'missing-dep', dependsOn: ['job_missing'],
    })).job
    await env.scheduler.tick()
    while (!order.includes('dep')) await new Promise(resolve => setTimeout(resolve, 1))
    assert.equal((await env.scheduler.getJob(child.jobId))?.state, 'queued')
    assert.equal((await env.scheduler.getJob(blocked.jobId))?.state, 'queued')
    assert.equal(order.includes('child'), false)
    depGate.resolve()
    await env.scheduler.whenIdle()
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(dep.jobId))?.state, 'done')
    assert.equal((await env.scheduler.getJob(child.jobId))?.state, 'done')
    assert.ok(order.indexOf('dep') < order.indexOf('child'))
    assert.equal((await env.scheduler.getJob(blocked.jobId))?.state, 'queued')
  } finally {
    await env.dispose()
  }
})

test('job success transitions running -> done with lease heartbeat, events, metrics, and log redaction', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const changed = collectChanged(env)
    const gate = deferred()
    let started = false
    env.scheduler.registerHandler('cleanup', async (_job, context) => {
      started = true
      assert.equal(context.budgetExceeded(), false)
      await gate.promise
    })
    const job = (await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      activityId: activity.activityId,
      idempotencyKey: 'job-lifecycle',
      payload: { secret: 'PAYLOAD_SECRET' },
    })).job
    await env.scheduler.tick()
    while (!started) await new Promise(resolve => setTimeout(resolve, 1))
    let live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.state, 'running')
    assert.equal(live?.leaseOwner, 'sched_test_1')
    assert.equal(live?.attempts, 1)
    assert.equal(live?.leaseUntil, env.clock.value + 30_000)
    assert.equal(events(env).some(event => event.kind === 'worker/started' && event.mail === 'none'), true)

    env.clock.value += 5_000
    assert.equal(await env.scheduler.heartbeat(job.jobId), true)
    live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.leaseUntil, env.clock.value + 30_000)
    assert.equal(await env.scheduler.heartbeat('job_missing'), false)

    gate.resolve()
    await env.scheduler.whenIdle()
    live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.state, 'done')
    assert.equal(live?.leaseOwner, undefined)
    assert.equal(live?.leaseUntil, undefined)
    assert.equal(live?.attempts, 1)
    const settled = events(env).find(event => event.kind === 'worker/settled')
    assert.equal(settled?.mail, 'none')
    assert.equal(settled?.summary, `job ${job.jobId} done attempts=1`)
    assert.ok(changed.some(payload => payload.scope === 'worker' && payload.botId === 'bot_1' && payload.activityId === activity.activityId))
    assert.equal(env.metrics.get('scheduler_jobs_done'), 1)
    assert.equal(env.logs.some(line => line.includes(job.jobId)), true)
    assert.equal(env.logs.some(line => line.includes('PAYLOAD_SECRET')), false)
    assert.equal(JSON.stringify(events(env)).includes('PAYLOAD_SECRET'), false)
  } finally {
    await env.dispose()
  }
})

test('retryable job failure requeues with backoff/jitter then dead-letter wakes the Bot; permanent and missing handlers dead immediately', async () => {
  const env = await createWakeEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const changed = collectChanged(env)
    env.scheduler.registerHandler('cleanup', async () => {
      throw new SchedulerJobError('bots/not-ready', 'ERROR_BODY_SECRET', true)
    })
    const job = (await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      activityId: activity.activityId,
      idempotencyKey: 'job-retry',
    })).job
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    let live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.state, 'queued')
    assert.equal(live?.attempts, 1)
    assert.equal(live?.lastError, 'bots/not-ready')
    assert.equal(live?.runAt, env.clock.value + 2_000)
    const failed = events(env).find(event => event.kind === 'worker/failed')
    assert.equal(failed?.mail, 'none')
    assert.equal(env.outbox().length, 0)
    assert.equal(env.logs.some(line => line.includes('ERROR_BODY_SECRET')), false)
    assert.equal(JSON.stringify(events(env)).includes('ERROR_BODY_SECRET'), false)

    env.clock.value += 1_999
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(job.jobId))?.attempts, 1)
    env.clock.value += 1
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.attempts, 2)
    assert.equal(live?.lastError, 'bots/not-ready')
    const deadEvent = events(env).find(event => event.kind === 'worker/dead')
    assert.equal(deadEvent?.mail, 'owed')
    assert.equal(env.metrics.get('scheduler_jobs_dead', { reason: 'bots/not-ready' }), 1)
    assert.ok(changed.some(payload => payload.scope === 'worker' && payload.botId === 'bot_1'))
    // Dead job woke the Bot through the outbox with a durable dedupe key and bounded fact.
    const outboxRow = env.outbox().find(row => row.idempotencyKey === `activity:${activity.activityId}:event:${deadEvent?.eventId}`)
    assert.ok(outboxRow)
    assert.equal(outboxRow?.kind, 'wake')
    assert.equal(outboxRow?.digestItem.kind, 'worker/dead')
    assert.equal(outboxRow?.state, 'owed')
    await env.wake.tick()
    assert.equal(env.outbox().find(row => row.outboxId === outboxRow?.outboxId)?.state, 'sent')
    assert.equal(env.delivered.length, 1)
    assert.ok(env.delivered[0]?.message !== undefined)
    assert.equal(JSON.stringify(env.delivered).includes('ERROR_BODY_SECRET'), false)

    // Permanent handler error dies on first attempt.
    const permanent = (await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      activityId: activity.activityId,
      idempotencyKey: 'job-permanent',
    })).job
    env.scheduler.registerHandler('cleanup', async () => {
      throw new SchedulerJobError('bots/invalid', 'permanent secret', false)
    })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    live = await env.scheduler.getJob(permanent.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.attempts, 1)
    assert.equal(live?.lastError, 'bots/invalid')

    // Kind with no injected handler fails permanently without running anything.
    const noHandler = (await env.scheduler.submitJob({
      kind: 'adapter_sync',
      botId: 'bot_1',
      activityId: activity.activityId,
      idempotencyKey: 'job-no-handler',
    })).job
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    live = await env.scheduler.getJob(noHandler.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.attempts, 1)
    assert.equal(live?.lastError, 'no-handler')
    assert.equal(env.metrics.get('scheduler_jobs_dead', { reason: 'no-handler' }), 1)
  } finally {
    await env.dispose()
  }
})

test('restart recovery requeues expired leased/running jobs preserving attempts and dead-letters over maxAttempts', async () => {
  const env = await createWakeEnv({ scheduler: { maxAttempts: 2 } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    let runs = 0
    env.scheduler.registerHandler('cleanup', async () => { runs += 1 })
    const job = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'job-recover', activityId: activity.activityId,
    })).job
    // Simulate a crash-left running row with an expired lease and one attempt already used.
    await env.domain.table('scheduler_jobs').put(job.jobId, {
      ...job,
      state: 'running',
      attempts: 1,
      leaseOwner: 'dead_instance',
      leaseUntil: env.clock.value - 1,
      rev: job.rev + 1,
      updatedAt: env.clock.value - 100,
    } as never)
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    let live = await env.scheduler.getJob(job.jobId)
    assert.equal(live?.state, 'done')
    assert.equal(live?.attempts, 2)
    assert.equal(runs, 1)
    const failed = events(env).find(event => event.kind === 'worker/failed')
    assert.equal(failed?.summary, `job ${job.jobId} lease expired, requeued attempts=1`)

    // A stale lease already at maxAttempts dead-letters and wakes the Bot.
    const deadJob = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'job-recover-dead', activityId: activity.activityId,
    })).job
    await env.domain.table('scheduler_jobs').put(deadJob.jobId, {
      ...deadJob,
      state: 'leased',
      attempts: 2,
      maxAttempts: 2,
      leaseOwner: 'dead_instance',
      leaseUntil: env.clock.value - 1,
      rev: deadJob.rev + 1,
    } as never)
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    live = await env.scheduler.getJob(deadJob.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.lastError, 'lease-expired')
    const deadEvent = events(env).find(event => event.kind === 'worker/dead' && event.summary === `job ${deadJob.jobId} dead code=lease-expired attempts=2`)
    assert.equal(deadEvent?.mail, 'owed')
    const wakeRow = env.outbox().find(row => row.idempotencyKey === `activity:${activity.activityId}:event:${deadEvent?.eventId}`)
    assert.ok(wakeRow)
    assert.equal(wakeRow?.state, 'owed')
  } finally {
    await env.dispose()
  }
})

test('budget circuit breaker: pre-run, post-run, and heartbeat abort dead-letter with budget-exceeded event and Bot wake', async () => {
  // Pre-run exceeded: handler must not run, main status untouched.
  const env = await createWakeEnv({ scheduler: { heartbeatMs: 20 } })
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity()
    const budgeted = await setSidecarBudget(env, activity.activityId, { maxTokens: 100 })
    await env.activity.appendUsage({
      activityId: activity.activityId,
      botId: 'bot_1',
      at: env.clock.value,
      input: 60,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      toolCalls: 0,
    })
    let called = false
    env.scheduler.registerHandler('worker_start', async () => { called = true })
    const pre = (await env.scheduler.submitJob({
      kind: 'worker_start',
      botId: 'bot_1',
      activityId: activity.activityId,
      idempotencyKey: 'job-budget-pre',
    })).job
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal(called, false)
    let live = await env.scheduler.getJob(pre.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.lastError, 'budget-exceeded')
    assert.equal(live?.attempts, 1)
    const budgetEvent = events(env).find(event => event.kind === 'activity/budget-exceeded')
    assert.equal(budgetEvent?.mail, 'owed')
    assert.ok(String(budgetEvent?.summary).includes('tokens=110'))
    assert.ok(String(budgetEvent?.summary).includes('maxTokens=100'))
    assert.equal(events(env).some(event => event.kind === 'worker/dead'), false)
    const unchanged = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    assert.equal(unchanged.status, budgeted.status)
    assert.equal(unchanged.rev, budgeted.rev)
    const wakeRow = env.outbox().find(row => row.idempotencyKey === `activity:${activity.activityId}:event:${budgetEvent?.eventId}`)
    assert.ok(wakeRow)
    assert.equal(wakeRow?.state, 'owed')
    assert.equal(wakeRow?.digestItem.kind, 'activity/budget-exceeded')
    await env.wake.tick()
    assert.equal(env.outbox().find(row => row.outboxId === wakeRow?.outboxId)?.state, 'sent')
    assert.equal(env.delivered.length, 1)
    assert.equal(env.metrics.get('scheduler_jobs_dead', { reason: 'budget-exceeded' }), 1)
    assert.equal((env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord).status, budgeted.status)

    // Post-run exceeded (usage written by the handler).
    const postActivity = await env.registerActivity()
    await setSidecarBudget(env, postActivity.activityId, { maxTokens: 100 })
    let postCalled = false
    env.scheduler.registerHandler('worker_retry', async () => {
      postCalled = true
      await env.activity.appendUsage({
        activityId: postActivity.activityId,
        botId: 'bot_1',
        at: env.clock.value,
        input: 70,
        output: 40,
        cacheRead: 0,
        cacheWrite: 0,
        toolCalls: 0,
      })
    })
    const post = (await env.scheduler.submitJob({
      kind: 'worker_retry',
      botId: 'bot_1',
      activityId: postActivity.activityId,
      idempotencyKey: 'job-budget-post',
    })).job
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal(postCalled, true)
    live = await env.scheduler.getJob(post.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.lastError, 'budget-exceeded')
    const postEvent = events(env).find(event => event.kind === 'activity/budget-exceeded' && String(event.summary).includes(post.jobId))
    assert.equal(postEvent?.mail, 'owed')
    assert.equal((env.domain.table('activity_sidecar').get(postActivity.activityId) as unknown as ActivitySidecarRecord).status, 'todo')
    assert.ok(env.outbox().some(row => row.idempotencyKey === `activity:${postActivity.activityId}:event:${postEvent?.eventId}`))

    // Mid-run heartbeat detects usage over budget and aborts the handler signal.
    const midActivity = await env.registerActivity()
    await setSidecarBudget(env, midActivity.activityId, { maxTokens: 50 })
    let signalAborted = false
    env.scheduler.registerHandler('cleanup', async (_job, context) => {
      await env.activity.appendUsage({
        activityId: midActivity.activityId,
        botId: 'bot_1',
        at: env.clock.value,
        input: 60,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        toolCalls: 0,
      })
      await new Promise<void>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => {
          signalAborted = true
          reject(new Error('aborted'))
        }, { once: true })
      })
    })
    const mid = (await env.scheduler.submitJob({
      kind: 'cleanup',
      botId: 'bot_1',
      activityId: midActivity.activityId,
      idempotencyKey: 'job-budget-mid',
    })).job
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal(signalAborted, true)
    live = await env.scheduler.getJob(mid.jobId)
    assert.equal(live?.state, 'dead')
    assert.equal(live?.lastError, 'budget-exceeded')
    assert.ok(events(env).some(event => event.kind === 'activity/budget-exceeded' && String(event.summary).includes(mid.jobId)))
  } finally {
    await env.dispose()
  }
})

test('archive hook cancels queued jobs and tick cancels jobs of an archived Bot without touching running ones', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const gate = deferred()
    env.scheduler.registerHandler('cleanup', async (job) => {
      if (job.idempotencyKey === 'running') await gate.promise
    })
    const running = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'running',
    })).job
    await env.scheduler.tick()
    while ((await env.scheduler.getJob(running.jobId))?.state !== 'running') await new Promise(resolve => setTimeout(resolve, 1))
    const queued = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'queued',
    })).job
    const cancelled = await env.scheduler.handleBotArchivedInDomain(env.domain, 'bot_1', env.clock.value)
    assert.equal(cancelled, 1)
    assert.equal((await env.scheduler.getJob(queued.jobId))?.state, 'canceled')
    assert.equal((await env.scheduler.getJob(queued.jobId))?.lastError, 'bot-archived')
    assert.equal((await env.scheduler.getJob(running.jobId))?.state, 'running')
    gate.resolve()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(running.jobId))?.state, 'done')

    // Tick also cancels queued jobs once the Bot row is archived (e.g. old data).
    await env.seedBot('bot_2')
    const stale = (await env.scheduler.submitJob({
      kind: 'cleanup', botId: 'bot_2', idempotencyKey: 'stale',
    })).job
    const bot = env.domain.table('bots').get('bot_2') as unknown as Record<string, unknown>
    await env.domain.table('bots').put('bot_2', { ...bot, archivedAt: 55 } as never)
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(stale.jobId))?.state, 'canceled')
  } finally {
    await env.dispose()
  }
})

test('start() polls at scheduler.pollMs with unref and ctx.effect cleanup', async () => {
  const env = await createWakeEnv()
  try {
    const logger: BotsLogger = { info() {}, warn() {}, debug() {} }
    const metrics = new BotsMetrics()
    const handles: Array<{ readonly unref: () => void; readonly cleared: { value: boolean }; readonly wasUnrefCalled: () => boolean }> = []
    let intervalMs = 0
    let callback: (() => void) | undefined
    let effectDisposer: (() => Promise<void> | void) | undefined
    const fakeCtx = {
      logger,
      effect(register: () => () => Promise<void> | void) {
        effectDisposer = register()
      },
    } as unknown as Context
    const scheduler = new BotScheduler(fakeCtx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      queue: env.queue,
      activity: env.activity,
      wake: env.wake,
      metrics,
      logger,
      timers: {
        setInterval(fn, ms) {
          intervalMs = ms
          callback = fn
          let unrefCalled = false
          const cleared = { value: false }
          const handle = {
            unref() { unrefCalled = true },
            cleared,
            wasUnrefCalled() { return unrefCalled },
          }
          handles.push(handle)
          return handle
        },
        clearInterval(handle) {
          ;(handle as { cleared: { value: boolean } }).cleared.value = true
        },
      },
      instanceId: 'sched_timer_test',
      rng: () => 0.5,
    })
    scheduler.start()
    assert.equal(intervalMs, 500)
    assert.equal(handles[0]?.wasUnrefCalled(), true)
    assert.equal(typeof callback, 'function')
    assert.ok(effectDisposer)
    await callback?.()
    await settle()
    await scheduler.whenIdle()
    await effectDisposer?.()
    assert.equal(handles[0]?.cleared.value, true)
  } finally {
    await env.dispose()
  }
})
