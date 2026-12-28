import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../src/shared/error-codes.ts'
import { BotAdminService } from '../src/host/remote.ts'
import {
  buildWakeDigest,
  type WakeDigestEntry,
  type WakeOutboxRecord,
} from '../src/host/wake.ts'
import {
  RETRY_BACKOFF_MS,
  classifyFailure,
  retryBackoffBaseMs,
  retryBackoffMs,
} from '../src/host/retry.ts'
import { createWakeEnv } from './wake-support.ts'

const OPTIONAL_ABSENT = { isAvailable: () => false } as const

function messageText(message: unknown): string {
  const content = (message as { readonly content?: readonly { readonly text?: string }[] }).content ?? []
  return content.map(block => block.text ?? '').join('')
}

function messageSource(message: unknown): string | undefined {
  return (message as { readonly source?: { readonly kind?: string } }).source?.kind
}

function outboxByKey(rows: readonly WakeOutboxRecord[], key: string): WakeOutboxRecord | undefined {
  return rows.find(row => row.idempotencyKey === key)
}

function collectChanged(env: Awaited<ReturnType<typeof createWakeEnv>>): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = []
  ;(env.ctx as unknown as { on(name: string, listener: (payload: Record<string, unknown>) => void): void })
    .on('dshBots/changed', payload => { seen.push(payload) })
  return seen
}

test('wake digest template is bounded, merges items, and never serializes extra transcript/toolargs/body fields', () => {
  const entries: WakeDigestEntry[] = Array.from({ length: 5 }, (_, index) => ({
    outboxId: `outbox_${index}`,
    digestItem: {
      issueId: `ISS-${index + 1}`,
      workerRunId: `wr_${index}`,
      kind: 'issue/assigned',
      fact: `fact ${index} ${'x'.repeat(600)}`,
      requiredAction: 'read the Matter issue and continue',
      idempotencyKey: `issue:ISS-${index + 1}:event:evt_${index}`,
      completedSteps: ['step-a'],
      transcript: 'TRANSCRIPT_SECRET_SHOULD_NOT_APPEAR',
      toolargs: '{"secret":"TOOLARGS_SECRET"}',
    } as never,
  }))
  const digest = buildWakeDigest(entries, { maxItems: 2, maxBytes: 4096 })
  assert.equal(digest.includedOutboxIds.length, 2)
  assert.equal(digest.overflowCount, 3)
  assert.ok(digest.text.includes('另有 3 条见活动面板'))
  assert.ok(digest.text.includes('NO_REPLY'))
  assert.ok(digest.bytes <= 4096)
  assert.equal(digest.bytes, Buffer.byteLength(digest.text, 'utf8'))
  assert.equal(digest.text.includes('TRANSCRIPT_SECRET_SHOULD_NOT_APPEAR'), false)
  assert.equal(digest.text.includes('TOOLARGS_SECRET'), false)
  assert.equal(digest.text.includes('x'.repeat(600)), false)
  for (const line of digest.text.split('\n').filter(entry => entry.startsWith('- '))) {
    const parsed = JSON.parse(line.slice(2)) as Record<string, unknown>
    assert.deepEqual(Object.keys(parsed).sort(), [
      'completedSteps', 'fact', 'idempotencyKey', 'issueId', 'kind', 'requiredAction', 'workerRunId',
    ])
    assert.equal(typeof parsed.fact, 'string')
    assert.ok(Buffer.byteLength(parsed.fact as string, 'utf8') <= 280)
  }

  // A tiny byte budget still produces a bounded message with an overflow note.
  const tiny = buildWakeDigest(entries, { maxItems: 20, maxBytes: 180 })
  assert.ok(tiny.bytes <= 180)
  assert.equal(tiny.bytes, Buffer.byteLength(tiny.text, 'utf8'))
  assert.ok(tiny.overflowCount > 0)
  assert.ok(tiny.text.includes('条见活动面板'))
})

test('retry backoff sequence and failure classification follow §16.14', () => {
  assert.deepEqual([...RETRY_BACKOFF_MS], [2000, 5000, 15000, 60000, 300000, 900000])
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(attempt => retryBackoffBaseMs(attempt)), [
    2000, 5000, 15000, 60000, 300000, 900000, 900000,
  ])
  assert.equal(retryBackoffMs(1, { rng: () => 0 }), 1600)
  assert.equal(retryBackoffMs(1, { rng: () => 0.5 }), 2000)
  assert.equal(retryBackoffMs(1, { rng: () => 1 }), 2400)

  assert.deepEqual(classifyFailure({ code: 'bots/not-ready' }), { retryable: true, code: 'bots/not-ready' })
  assert.deepEqual(classifyFailure({ code: 'session/agent-busy' }), { retryable: true, code: 'session/agent-busy' })
  assert.deepEqual(classifyFailure({
    code: 'session/agent-busy',
    details: { reason: 'use subagent delivery for this child session' },
  }), { retryable: false, code: 'target-subagent' })
  assert.deepEqual(classifyFailure({ code: 'bots/invalid' }), { retryable: false, code: 'bots/invalid' })
  assert.deepEqual(classifyFailure({ status: 503 }), { retryable: true, code: 'http/503' })
  assert.deepEqual(classifyFailure({ status: 400 }), { retryable: false, code: 'http/400' })
  assert.deepEqual(classifyFailure({ code: 'custom', retryable: false }), { retryable: false, code: 'custom' })
  assert.deepEqual(classifyFailure(new Error('network down')), { retryable: true, code: 'unknown' })
})

test('wake outbox dedupes idempotencyKey, delivers one native followup, flushes, and bumps revision', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const changed = collectChanged(env)
    const key = 'issue:ISS-1:event:evt_manual'
    const first = await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      kind: 'question-answered',
      idempotencyKey: key,
      digestItem: {
        issueId: 'ISS-1',
        workerRunId: 'wr_1',
        kind: 'issue/assigned',
        fact: 'SECRET_FACT_SHOULD_NOT_LOG',
        requiredAction: 'Read the Matter issue and continue.',
        completedSteps: ['step one'],
      },
      extra: 'SHOULD_NOT_SURVIVE',
    } as never)
    assert.equal(first.created, true)
    const duplicate = await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      kind: 'question-answered',
      idempotencyKey: key,
      digestItem: { fact: 'different' },
      extra: 'ignored',
    } as never)
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.outbox.outboxId, first.outbox.outboxId)
    assert.equal(env.outbox().length, 1)
    assert.equal(first.outbox.issueId, 'ISS-1')

    await env.wake.tick()
    assert.equal(env.delivered.length, 1)
    const delivered = env.delivered[0]
    assert.ok(delivered)
    assert.equal(delivered.sessionId, 'session-home-bot_1')
    assert.equal(messageSource(delivered.message), 'dsh-bots-wake')
    const text = messageText(delivered.message)
    assert.ok(text.includes(key))
    assert.ok(text.includes('ISS-1'))
    assert.ok(text.includes('NO_REPLY'))
    assert.equal(text.includes('SHOULD_NOT_SURVIVE'), false)
    assert.equal(text.includes('transcript'), false)
    assert.equal(text.includes('toolargs'), false)
    assert.deepEqual(env.flushCalls, ['session-home-bot_1'])

    const row = env.outbox()[0]
    assert.ok(row)
    assert.equal(row.state, 'sent')
    assert.equal(row.attempts, 1)
    assert.equal(row.messageId, (delivered.message as { readonly id: string }).id)
    assert.equal(row.sentAt, env.clock.value)
    assert.equal(row.lastError, undefined)
    assert.equal(env.domain.table('delivery_slots').get('bot_1')?.leaseUntil, 0)
    assert.equal(env.metrics.get('wake_owed'), 1)
    assert.equal(env.metrics.get('wake_sent'), 1)
    assert.equal(env.metrics.get('wake_attempts'), 1)
    assert.ok(changed.some(payload => payload.scope === 'bot' && payload.botId === 'bot_1'))
    assert.equal(env.logs.some(line => line.includes('SECRET_FACT_SHOULD_NOT_LOG')), false)
    assert.ok(env.logs.some(line => line.includes('outboxId=') || line.includes('botId=bot_1')))

    // Duplicate key never delivers a second message.
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { fact: 'dup' },
    })
    await env.wake.tick()
    assert.equal(env.delivered.length, 1)
  } finally {
    await env.dispose()
  }
})

test('retryable failure backs off with jitter, retries from owed, and succeeds; exhausted attempts dead-letter', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    env.flushOk = false
    const key = 'issue:ISS-1:event:evt_retry'
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { kind: 'activity/note', fact: 'retry fact', requiredAction: 'act' },
    })
    await env.wake.tick()
    let row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.state, 'owed')
    assert.equal(row?.attempts, 1)
    assert.equal(row?.lastError, 'flush-rejected')
    assert.equal(row?.nextAttemptAt, env.clock.value + 2000)
    assert.equal(env.delivered.length, 1) // followup is attempted before flush rejects; retry is at-least-once
    assert.equal(env.flushCalls.length, 1)
    assert.equal(env.domain.table('delivery_slots').get('bot_1')?.leaseUntil, 0)
    // Not due yet: no claim.
    env.clock.value += 1999
    await env.wake.tick()
    row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.attempts, 1)
    // Due at +2000: second attempt backs off to 5s.
    env.clock.value += 1
    await env.wake.tick()
    row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.state, 'owed')
    assert.equal(row?.attempts, 2)
    assert.equal(row?.nextAttemptAt, env.clock.value + 5000)
    env.flushOk = true
    env.clock.value += 5000
    await env.wake.tick()
    row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.state, 'sent')
    assert.equal(row?.attempts, 3)
    assert.equal(env.delivered.length, 3)
    assert.equal(env.flushCalls.length, 3)
    assert.equal(env.metrics.get('wake_attempts'), 3)
  } finally {
    await env.dispose()
  }

  // maxAttempts exhaustion -> dead + changed + no automatic re-wake.
  const deadEnv = await createWakeEnv({ wake: { maxAttempts: 2 } })
  try {
    await deadEnv.seedBot('bot_1')
    const changed = collectChanged(deadEnv)
    deadEnv.flushOk = false
    const key = 'issue:ISS-1:event:evt_dead'
    await deadEnv.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { fact: 'dead fact', requiredAction: 'act' },
    })
    await deadEnv.wake.tick()
    assert.equal(deadEnv.outbox()[0]?.attempts, 1)
    deadEnv.clock.value += 2000
    await deadEnv.wake.tick()
    const row = deadEnv.outbox()[0]
    assert.equal(row?.state, 'dead')
    assert.equal(row?.attempts, 2)
    assert.equal(row?.lastError, 'flush-rejected')
    assert.equal(deadEnv.metrics.get('wake_attempts'), 2)
    assert.equal(deadEnv.metrics.get('wake_dead', { reason: 'flush-rejected' }), 1)
    assert.ok(changed.some(payload => payload.scope === 'bot' && payload.botId === 'bot_1'))
    const deliveredBefore = deadEnv.delivered.length
    deadEnv.clock.value += 1_000_000
    await deadEnv.wake.tick()
    assert.equal(deadEnv.delivered.length, deliveredBefore)
    assert.equal(deadEnv.outbox()[0]?.state, 'dead')
  } finally {
    await deadEnv.dispose()
  }
})

test('permanent wake failures dead-letter immediately (archived session, missing home session, subagent target)', async () => {
  // Archived Home session.
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    env.archivedSessionIds.add('session-home-bot_1')
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-archived',
      digestItem: { fact: 'archived session' },
    })
    await env.wake.tick()
    const row = env.outbox()[0]
    assert.equal(row?.state, 'dead')
    assert.equal(row?.attempts, 1)
    assert.equal(row?.lastError, 'session-archived')
    assert.equal(env.flushCalls.length, 0)
    assert.equal(env.delivered.length, 0)
  } finally {
    await env.dispose()
  }

  // Missing Home session after a failed repair attempt.
  const missingEnv = await createWakeEnv()
  try {
    await missingEnv.seedBot('bot_1')
    const bot = missingEnv.domain.table('bots').get('bot_1') as unknown as Record<string, unknown>
    await missingEnv.domain.table('bots').put('bot_1', { ...bot, homeSessionId: undefined } as never)
    missingEnv.agents.delete('session-home-bot_1')
    await missingEnv.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-missing',
      digestItem: { fact: 'missing home session' },
    })
    await missingEnv.wake.tick()
    assert.equal(missingEnv.ensureHomeSessionCalls, 1)
    const row = missingEnv.outbox()[0]
    assert.equal(row?.state, 'dead')
    assert.equal(row?.lastError, BOT_ERROR_CODES.homeSessionUnavailable)
    assert.equal(missingEnv.delivered.length, 0)
  } finally {
    await missingEnv.dispose()
  }

  // Target belongs to subagent routing.
  const subagentEnv = await createWakeEnv()
  try {
    await subagentEnv.seedBot('bot_1')
    subagentEnv.addAgent('session-home-bot_1', { origin: 'subagent' })
    await subagentEnv.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-subagent',
      digestItem: { fact: 'subagent target' },
    })
    await subagentEnv.wake.tick()
    assert.equal(subagentEnv.outbox()[0]?.state, 'dead')
    assert.equal(subagentEnv.outbox()[0]?.lastError, 'target-subagent')
    assert.equal(subagentEnv.delivered.length, 0)

    // The installed controller's session/agent-busy subagent ownership error is also permanent.
    subagentEnv.resolveOverrides.set('session-home-bot_1', {
      error: {
        code: 'session/agent-busy',
        details: { reason: 'use subagent delivery for this child session' },
      },
    })
    await subagentEnv.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-2',
      idempotencyKey: 'k-subagent-error',
      digestItem: { fact: 'subagent error target' },
    })
    await subagentEnv.wake.tick()
    const row = subagentEnv.outbox().find(item => item.idempotencyKey === 'k-subagent-error')
    assert.equal(row?.state, 'dead')
    assert.equal(row?.lastError, 'target-subagent')
  } finally {
    await subagentEnv.dispose()
  }

  // Generic retryable busy from the controller stays owed with the stable code.
  const busyEnv = await createWakeEnv()
  try {
    await busyEnv.seedBot('bot_1')
    busyEnv.resolveOverrides.set('session-home-bot_1', {
      error: { code: 'session/agent-busy', details: { reason: 'generic busy' } },
    })
    await busyEnv.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-busy',
      digestItem: { fact: 'busy' },
    })
    await busyEnv.wake.tick()
    const row = busyEnv.outbox()[0]
    assert.equal(row?.state, 'owed')
    assert.equal(row?.attempts, 1)
    assert.equal(row?.lastError, 'session/agent-busy')
    assert.equal(row?.nextAttemptAt, busyEnv.clock.value + 2000)
  } finally {
    await busyEnv.dispose()
  }
})

test('optional service degradation repairs a missing Home session and never throws uncaught without sessionController', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const bot = env.domain.table('bots').get('bot_1') as unknown as Record<string, unknown>
    await env.domain.table('bots').put('bot_1', { ...bot, homeSessionId: undefined } as never)
    env.agents.delete('session-home-bot_1')
    env.ensureHomeSession = async (botId: string) => {
      const current = env.domain.table('bots').get(botId) as unknown as Record<string, unknown>
      await env.domain.table('bots').put(botId, { ...current, homeSessionId: 'session-repaired' } as never)
      env.addAgent('session-repaired')
      return { homeSessionId: 'session-repaired' }
    }
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-repair',
      digestItem: { fact: 'repair' },
    })
    await env.wake.tick()
    assert.equal(env.outbox()[0]?.state, 'sent')
    assert.equal(env.delivered[0]?.sessionId, 'session-repaired')
  } finally {
    await env.dispose()
  }

  const degraded = await createWakeEnv({ withSessionController: false })
  try {
    await degraded.seedBot('bot_1')
    degraded.agents.delete('session-home-bot_1')
    await degraded.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: 'k-degraded',
      digestItem: { fact: 'degraded' },
    })
    await degraded.wake.tick()
    const row = degraded.outbox()[0]
    assert.equal(row?.state, 'owed')
    assert.equal(row?.attempts, 1)
    assert.equal(row?.lastError, BOT_ERROR_CODES.notReady)
  } finally {
    await degraded.dispose()
  }
})

test('delivery_slots single-flight lease blocks delivery until expiry and recovers crashed inflight rows', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const key = 'issue:ISS-1:event:evt_slot'
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { fact: 'slot fact' },
    })
    await env.domain.table('delivery_slots').put('bot_1', {
      botId: 'bot_1',
      claimedBy: 'other_instance',
      leaseUntil: env.clock.value + 5000,
      updatedAt: env.clock.value,
    } as never)
    await env.wake.tick()
    let row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.state, 'owed')
    assert.equal(row?.attempts, 0)
    assert.equal(env.delivered.length, 0)
    env.clock.value += 5001
    await env.wake.tick()
    row = env.outbox().find(item => item.idempotencyKey === key)
    assert.equal(row?.state, 'sent')
    assert.equal(env.delivered.length, 1)

    // In-flight lease still live: untouched. Expired: recovered and redelivered at-least-once.
    const secondKey = 'issue:ISS-2:event:evt_inflight'
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-2',
      idempotencyKey: secondKey,
      digestItem: { fact: 'inflight fact' },
    })
    const pending = outboxByKey(env.outbox(), secondKey)
    assert.ok(pending)
    await env.domain.table('mail_outbox').put(pending.outboxId, {
      ...pending,
      state: 'inflight',
      attempts: 1,
      claimedBy: 'crashed_instance',
      leaseUntil: env.clock.value + 5000,
      updatedAt: env.clock.value,
      rev: pending.rev + 1,
    } as never)
    await env.wake.tick()
    assert.equal(outboxByKey(env.outbox(), secondKey)?.state, 'inflight')
    assert.equal(env.delivered.length, 1)
    env.clock.value += 5001
    await env.wake.tick()
    const recovered = outboxByKey(env.outbox(), secondKey)
    assert.equal(recovered?.state, 'sent')
    assert.equal(recovered?.attempts, 2)
    assert.equal(env.delivered.length, 2)
  } finally {
    await env.dispose()
  }
})

test('retryOutbox replays sent/dead rows with the same id and idempotencyKey, and Remote stays owner-only', async () => {
  const env = await createWakeEnv({ wake: { maxAttempts: 1 } })
  try {
    await env.seedBot('bot_1')
    env.flushOk = false
    const key = 'issue:ISS-1:event:evt_replay'
    const enqueued = await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { fact: 'replay fact', requiredAction: 'act' },
    })
    await env.wake.tick()
    const dead = env.outbox()[0]
    assert.equal(dead?.state, 'dead')

    // Non-owner is refused before storage writes.
    const invocation = {
      request: { namespace: 'dshBots', method: 'retryOutbox', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    } as unknown as RemoteInvocation
    const nonOwner = new BotAdminService(new Context().extend({ invocation }), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: OPTIONAL_ABSENT,
      store: env.store,
      mutationQueue: env.queue,
      wake: env.wake,
    })
    await assert.rejects(nonOwner.retryOutbox(dead.outboxId), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })

    const owner = new BotAdminService(new Context(), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: OPTIONAL_ABSENT,
      store: env.store,
      mutationQueue: env.queue,
      wake: env.wake,
    })
    const replayed = await owner.retryOutbox(dead.outboxId)
    assert.equal(replayed.outboxId, dead.outboxId)
    assert.equal(replayed.idempotencyKey, key)
    assert.equal(replayed.state, 'owed')
    assert.equal(replayed.attempts, 0)
    assert.equal(replayed.replayCount, 1)
    assert.equal(env.outbox().length, 1)
    env.flushOk = true
    await env.wake.tick()
    const row = env.outbox()[0]
    assert.equal(row?.state, 'sent')
    assert.equal(row?.replayCount, 1)
    assert.equal(row?.attempts, 1)
    assert.equal(env.delivered.length, 2)
    assert.ok(messageText(env.delivered[0]?.message).includes(key))
    assert.ok(messageText(env.delivered[1]?.message).includes(key))

    // Sent rows are also replayable; replaying an owed row is refused.
    const replayedSent = await env.wake.retryOutbox(enqueued.outbox.outboxId)
    assert.equal(replayedSent.state, 'owed')
    assert.equal(replayedSent.replayCount, 2)
    await env.wake.tick()
    assert.equal(env.outbox()[0]?.state, 'sent')
    assert.equal(env.delivered.length, 3)
    assert.ok(messageText(env.delivered[2]?.message).includes(key))
    await env.wake.enqueue({
      botId: 'bot_1',
      idempotencyKey: 'k-owed',
      digestItem: { fact: 'stay owed' },
    })
    const owedRow = outboxByKey(env.outbox(), 'k-owed')
    assert.ok(owedRow)
    await assert.rejects(env.wake.retryOutbox(owedRow.outboxId), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/locked')
      assert.deepEqual((error as { details?: unknown }).details, { reason: 'outbox-state-owed' })
      return true
    })
    await assert.rejects(env.wake.retryOutbox('missing_outbox'), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      assert.deepEqual((error as { details?: unknown }).details, { outboxId: 'missing_outbox' })
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('paused Bots defer wakes, archived Bots and archive hook dead-letter or cancel pending rows', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const bot = env.domain.table('bots').get('bot_1') as unknown as Record<string, unknown>
    await env.domain.table('bots').put('bot_1', { ...bot, paused: true } as never)
    const key = 'issue:ISS-1:event:evt_paused'
    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-1',
      idempotencyKey: key,
      digestItem: { fact: 'paused fact' },
    })
    await env.wake.tick()
    assert.equal(outboxByKey(env.outbox(), key)?.state, 'owed')
    assert.equal(outboxByKey(env.outbox(), key)?.attempts, 0)
    assert.equal(env.delivered.length, 0)
    await env.domain.table('bots').put('bot_1', { ...bot, paused: false } as never)
    await env.wake.tick()
    assert.equal(outboxByKey(env.outbox(), key)?.state, 'sent')

    await env.wake.enqueue({
      botId: 'bot_1',
      issueId: 'ISS-2',
      idempotencyKey: 'k-archive-hook',
      digestItem: { fact: 'hook cancel' },
    })
    const cancelled = await env.wake.handleBotArchivedInDomain(env.domain, 'bot_1', env.clock.value)
    assert.equal(cancelled, 1)
    const deadRow = outboxByKey(env.outbox(), 'k-archive-hook')
    assert.equal(deadRow?.state, 'dead')
    assert.equal(deadRow?.lastError, 'bot-archived')

    // Archived bot at tick time dead-letters owed rows before claim.
    await env.seedBot('bot_2')
    await env.domain.table('bots').put('bot_2', { ...(env.domain.table('bots').get('bot_2') as unknown as Record<string, unknown>), archivedAt: 123 } as never)
    await env.wake.enqueue({
      botId: 'bot_2',
      issueId: 'ISS-3',
      idempotencyKey: 'k-archived-bot',
      digestItem: { fact: 'archived bot' },
    })
    await env.wake.tick()
    const archivedRow = outboxByKey(env.outbox(), 'k-archived-bot')
    assert.equal(archivedRow?.state, 'dead')
    assert.equal(archivedRow?.lastError, 'bot-archived')
    assert.equal(env.delivered.length, 1)
  } finally {
    await env.dispose()
  }
})

test('scheduleDeferredReminder uses ctx.schedule instead of mail_outbox and degrades cleanly', async () => {
  const env = await createWakeEnv()
  try {
    await env.seedBot('bot_1')
    const at = env.clock.value + 60_000
    const result = await env.wake.scheduleDeferredReminder({
      botId: 'bot_1',
      at,
      prompt: 'check the snoozed issue',
      title: 'snooze wake',
    })
    assert.deepEqual(result, { scheduled: true, scheduleId: 'schedule_1' })
    assert.equal(env.scheduleCalls.length, 1)
    assert.deepEqual(env.scheduleCalls[0], {
      title: 'snooze wake',
      prompt: 'check the snoozed issue',
      timing: { kind: 'at', at: new Date(at).toISOString() },
      target: { kind: 'session', sessionId: 'session-home-bot_1' },
    })
    assert.equal(env.outbox().length, 0)

    const bot = env.domain.table('bots').get('bot_1') as unknown as Record<string, unknown>
    await env.domain.table('bots').put('bot_1', { ...bot, homeSessionId: undefined } as never)
    const noSession = await env.wake.scheduleDeferredReminder({ botId: 'bot_1', at, prompt: 'later' })
    assert.deepEqual(noSession, { scheduled: false, reason: 'home-session-missing' })
    env.scheduleError = { code: 'schedule/input-invalid' }
    await env.domain.table('bots').put('bot_1', bot as never)
    const failed = await env.wake.scheduleDeferredReminder({ botId: 'bot_1', at, prompt: 'later' })
    assert.deepEqual(failed, { scheduled: false, reason: 'schedule/input-invalid' })
    await assert.rejects(env.wake.scheduleDeferredReminder({ botId: 'bot_missing', at, prompt: 'later' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })
  } finally {
    await env.dispose()
  }

  const noSchedule = await createWakeEnv({ withSchedule: false })
  try {
    await noSchedule.seedBot('bot_1')
    const result = await noSchedule.wake.scheduleDeferredReminder({
      botId: 'bot_1',
      at: noSchedule.clock.value + 1000,
      prompt: 'later',
    })
    assert.deepEqual(result, { scheduled: false, reason: 'schedule-unavailable' })
    assert.equal(noSchedule.outbox().length, 0)
  } finally {
    await noSchedule.dispose()
  }
})
