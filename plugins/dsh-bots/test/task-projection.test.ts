import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMatterEnv } from './matter-support.ts'

function bindIssue(env: Awaited<ReturnType<typeof createMatterEnv>>, botId: string, issueId: string): Promise<void> {
  return env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
    linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: env.clock.value,
  } as never)
}

test('observeTodoWrite projects todo snapshots into Matter as bots/step rows with progress and last-wins batches', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Projection target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)

    // First writeSeq batch: two todos, one in progress.
    await env.projection.observeTodoWrite({
      sessionId: 'session-home-bot_1',
      seq: 3,
      at: 1000,
      todos: [
        { content: 'Read the issue', status: 'completed' },
        { content: 'Draft the fix', status: 'in_progress' },
      ],
    })
    assert.equal(fake.timelineRows.length, 2)
    const first = fake.timelineRows.map(row => row.payload)
    assert.deepEqual(first.map(payload => payload.status), ['done', 'active'])
    assert.deepEqual(first.map(payload => payload.sourceId), ['session-home-bot_1:3:0', 'session-home-bot_1:3:1'])
    assert.deepEqual(first.map(payload => payload.progress), [{ done: 1, total: 2 }, { done: 1, total: 2 }])
    assert.deepEqual(first.map(payload => payload.index), [0, 1])
    assert.equal(first[0]?.sourceKind, 'dsh-todo')
    assert.equal(fake.timelineRows[0]?.uid, 'bots:step:session-home-bot_1:3:0')

    // Repeating the same batch is idempotent on uid.
    await env.projection.observeTodoWrite({
      sessionId: 'session-home-bot_1',
      seq: 3,
      at: 1000,
      todos: [
        { content: 'Read the issue', status: 'completed' },
        { content: 'Draft the fix', status: 'in_progress' },
      ],
    })
    assert.equal(fake.timelineRows.length, 2)

    // A newer writeSeq is a new batch (last-wins read rule by max seq per session).
    await env.projection.observeTodoWrite({
      sessionId: 'session-home-bot_1',
      seq: 7,
      at: 2000,
      todos: [{ content: 'Draft the fix', status: 'completed' }],
    })
    assert.equal(fake.timelineRows.length, 3)
    const latest = fake.timelineRows.at(-1)?.payload
    assert.equal(latest?.seq, 7)
    assert.equal(latest?.status, 'done')
    assert.deepEqual(latest?.progress, { done: 1, total: 1 })

    // Every step row carries a confirmed projection intent.
    const intents = await env.projection.listIntents({ issueId: issue.id, kind: 'timeline-step' })
    assert.equal(intents.length, 3)
    assert.ok(intents.every(intent => intent.state === 'confirmed'))
    assert.equal(intents.every(intent => intent.requestId === `bot-timeline:bots/step:${String(intent.sourceId)}`), true)
  } finally {
    await env.dispose()
  }
})

test('observeTodoWrite skips unbound Bots and unknown sessions without touching Matter', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Unbound target', 'todo')
    // Not bound to bot_1: explicit issueId is rejected by the ownership guard.
    await env.projection.observeTodoWrite({
      sessionId: 'session-home-bot_1',
      seq: 1,
      issueId: issue.id,
      todos: [{ content: 'should not project', status: 'pending' }],
    })
    // Unknown session projects nothing either.
    await env.projection.observeTodoWrite({
      sessionId: 'session-unknown',
      seq: 1,
      todos: [{ content: 'should not project', status: 'pending' }],
    })
    assert.equal(fake.timelineRows.length, 0)
    assert.equal((await env.projection.listIntents()).length, 0)
  } finally {
    await env.dispose()
  }
})

test('observeWorkerTerminal writes a bounded bots/report row with evidence and links', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Report target', 'in_progress')
    await env.domain.table('worker_runs').put('wr_1', {
      workerRunId: 'wr_1', issueId: issue.id, botId: 'bot_1', adapter: 'dsh-session', state: 'succeeded',
      attempt: 1, createdAt: 1, updatedAt: 1, rev: 1, sessionId: 'session-worker-1',
    } as never)

    const longSummary = 'x'.repeat(5000)
    await env.projection.observeWorkerTerminal({
      workerRunId: 'wr_1',
      botId: 'bot_1',
      sessionId: 'session-worker-1',
      status: 'succeeded',
      summary: longSummary,
      evidence: [{ kind: 'command', ref: 'pnpm vitest', note: 'green' }],
      links: [{ kind: 'pr', value: 'https://example.invalid/pr/1' }],
      at: 3000,
    })
    assert.equal(fake.timelineRows.length, 1)
    const row = fake.timelineRows[0]
    assert.ok(row !== undefined)
    assert.equal(row.uid, 'bots:report:wr_1:1')
    const payload = row.payload
    assert.equal(payload.sourceKind, 'dsh-report')
    assert.equal(payload.status, 'succeeded')
    assert.equal(payload.workerRunId, 'wr_1')
    assert.equal(payload.sessionId, 'session-worker-1')
    assert.equal(Buffer.byteLength(String(payload.summary), 'utf8') <= 4096, true)
    assert.deepEqual(payload.evidence, [{ kind: 'command', ref: 'pnpm vitest', note: 'green' }])
    assert.deepEqual(payload.links, [{ kind: 'pr', value: 'https://example.invalid/pr/1' }])

    // Terminal write records the Bot↔issue link and a confirmed report intent.
    const link = [...env.domain.table('bot_links').entries()].find(([, record]) => record.botId === 'bot_1' && record.issueId === issue.id)
    assert.ok(link)
    const intents = await env.projection.listIntents({ issueId: issue.id, kind: 'timeline-report' })
    assert.equal(intents.length, 1)
    assert.equal(intents[0]?.state, 'confirmed')

    // Failed and canceled statuses map onto the report vocabulary.
    await env.projection.observeWorkerTerminal({ workerRunId: 'wr_1', botId: 'bot_1', status: 'failed', summary: 'boom', terminalSeq: 2 })
    assert.equal(fake.timelineRows[1]?.payload.status, 'failed')
    await env.projection.observeWorkerTerminal({ workerRunId: 'wr_1', botId: 'bot_1', status: 'canceled', summary: 'stop', terminalSeq: 3 })
    assert.equal(fake.timelineRows[2]?.payload.status, 'canceled')
  } finally {
    await env.dispose()
  }
})

test('TaskProjection retries a transiently failed timeline write with the stored payload and the same requestId', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Retry target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)

    fake.failNextApi.add('appendBotTimeline')
    await env.projection.observeTodoWrite({
      sessionId: 'session-home-bot_1',
      seq: 1,
      at: 1000,
      todos: [{ content: 'First step', status: 'pending' }],
    })
    assert.equal(fake.timelineRows.length, 0)
    const pending = await env.projection.listIntents({ issueId: issue.id, state: 'pending' })
    assert.equal(pending.length, 1)
    assert.equal(pending[0]?.attempts, 1)
    assert.equal((pending[0]?.nextAttemptAt ?? 0) > env.clock.value, true)

    // Before backoff elapses nothing is re-attempted.
    const early = await env.projection.retryPendingIntents()
    assert.equal(early.retried, 0)

    env.clock.value += 2_000
    const retried = await env.projection.retryPendingIntents()
    assert.equal(retried.retried, 1)
    assert.equal(retried.confirmed, 1)
    assert.equal(fake.timelineRows.length, 1)
    assert.equal(fake.timelineRows[0]?.payload.content, 'First step')
    assert.equal(fake.timelineRows[0]?.uid, 'bots:step:session-home-bot_1:1:0')
    const confirmed = await env.projection.listIntents({ issueId: issue.id, kind: 'timeline-step' })
    assert.equal(confirmed[0]?.state, 'confirmed')
    assert.equal(confirmed[0]?.attempts, 2)
    // The replay payload row is released once the intent is terminal.
    assert.equal(env.domain.table('idempotency_keys').get(`timeline_payload_${String(confirmed[0]?.intentId)}`), undefined)
  } finally {
    await env.dispose()
  }
})
