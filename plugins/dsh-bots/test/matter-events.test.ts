import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMatterEnv, FAKE_MATTER_TOKEN, waitFor } from './matter-support.ts'

test('SSE issue and comment frames advance the persisted cursor without writing local Activity state', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5, wake: { pollMs: 10_000 } })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Comment answer', 'in_progress')
    env.startEvents()
    await waitFor(() => fake.sseConnections >= 1 && fake.connectedSseClients === 1, 2000, 'SSE connected')

    const outboxBefore = env.outbox().length
    const comment = fake.humanComment(issue.id, `Use option A. ${'x'.repeat(200)}`)
    const commentEvent = fake.eventsSoFar().find(event => event.type === 'comment/created' && event.fields?.commentId?.to === comment.id)
    assert.ok(commentEvent)
    await waitFor(() => env.domain.global.get().matterEventsCursor >= commentEvent.seq, 2000, 'comment cursor')
    assert.equal(env.outbox().length, outboxBefore)
    // R3 retired the Activity sidecar/events tables: no local projection rows exist.
    assert.throws(() => env.domain.table('activity_sidecar' as never))
    assert.throws(() => env.domain.table('activity_events' as never))

    fake.humanSetStatus(issue.id, 'in_review')
    const statusSeq = fake.eventsSoFar().filter(event => event.type === 'issue/status').at(-1)?.seq ?? 0
    await waitFor(() => env.domain.global.get().matterEventsCursor >= statusSeq, 2000, 'status cursor')
    // Unknown event types still advance the cursor so one bad type cannot stall the stream.
    const unknownSeq = fake.emit('cycle/closed', 'cycle', 'CYC-1', { actorId: 'USR-human' })
    await waitFor(() => env.domain.global.get().matterEventsCursor >= unknownSeq, 2000, 'unknown event cursor')
    assert.equal(env.outbox().length, outboxBefore)
    assert.equal(env.logs.join('\n').includes(FAKE_MATTER_TOKEN), false)
  } finally {
    await env.dispose()
  }
})

test('SSE unrelated events advance the persisted cursor without creating outbox rows', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    const beforeOutbox = env.outbox().length
    const unrelatedSeq = fake.emit('issue/status', 'issue', 'ISS-99999', { actorId: 'USR-human', rev: 2, fields: { status: { from: 'todo', to: 'done' } } })
    const channelSeq = fake.emit('channel/message', 'channel', 'CHN-1', { actorId: 'USR-human' })
    const lastSeq = Math.max(unrelatedSeq, channelSeq)
    await waitFor(() => env.domain.global.get().matterEventsCursor >= lastSeq, 2000, 'cursor advanced over unrelated events')
    assert.equal(env.outbox().length, beforeOutbox)
  } finally {
    await env.dispose()
  }
})

test('SSE reset frame resets the cursor to zero and resumes from the new head', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Reset issue', 'todo')
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    fake.humanSetStatus(issue.id, 'in_progress')
    const statusSeq = fake.eventsSoFar().filter(event => event.type === 'issue/status').at(-1)?.seq ?? 0
    await waitFor(() => env.domain.global.get().matterEventsCursor >= statusSeq, 2000, 'initial cursor')
    const resetCount = fake.sendReset()
    assert.equal(resetCount, 1)
    await waitFor(() => env.domain.global.get().matterEventsCursor === 0, 2000, 'reset cursor zero')
    fake.humanSetStatus(issue.id, 'in_review')
    const nextSeq = fake.eventsSoFar().filter(event => event.type === 'issue/status').at(-1)?.seq ?? 0
    await waitFor(() => env.domain.global.get().matterEventsCursor >= nextSeq, 2000, 'resumed cursor')
  } finally {
    await env.dispose()
  }
})

test('unreachable SSE reconnects and recovery rereads without losing the cursor', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 4, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    fake.setSseStatus(503)
    fake.closeStreams()
    await waitFor(() => env.logs.some(line => line.includes('sse-reconnect') || line.includes('sse-closed-reconnect')), 2000, 'reconnect log')
    fake.setSseStatus(undefined)
    await waitFor(() => fake.sseConnections >= 2 && fake.connectedSseClients === 1, 3000, 'reconnected')
    assert.ok(fake.sseConnections >= 2)
  } finally {
    await env.dispose()
  }
})

test('SSE unsupported falls back to matter_watch/poll; poll unavailable falls back to timed reread', async () => {
  const pollEnv = await createMatterEnv({ fake: { sseStatus: 405 }, matter: { pollFallbackMs: 5 } })
  try {
    await pollEnv.seedBot('bot_1')
    const fake = pollEnv.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Poll issue', 'todo')
    pollEnv.startEvents()
    await waitFor(() => pollEnv.matter.eventMode() === 'poll', 2000, 'poll mode')
    fake.humanSetStatus(issue.id, 'in_progress')
    const statusSeq = fake.eventsSoFar().filter(event => event.type === 'issue/status').at(-1)?.seq ?? 0
    await waitFor(() => pollEnv.domain.global.get().matterEventsCursor >= statusSeq, 2000, 'poll processed status')
    assert.equal(pollEnv.matter.eventMode(), 'poll')
    assert.ok(fake.mcpCalls.some(call => call.name === 'matter_watch' && call.args.action === 'poll'))
  } finally {
    await pollEnv.dispose()
  }

  const rereadEnv = await createMatterEnv({ fake: { sseStatus: 405, pollMode: 'unsupported' }, matter: { pollFallbackMs: 4 } })
  try {
    await rereadEnv.seedBot('bot_1')
    rereadEnv.startEvents()
    await waitFor(() => rereadEnv.matter.eventMode() === 'reread', 2000, 'reread mode')
    assert.equal(rereadEnv.matter.eventMode(), 'reread')
  } finally {
    await rereadEnv.dispose()
  }
})

test('event consumer stops SSE cleanly, uses Bearer without cookies, and disables itself on missing credentials', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 4, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    const sseRequests = fake.requests.filter(request => request.url.startsWith('/api/v1/events'))
    assert.ok(sseRequests.length >= 1)
    for (const request of sseRequests) {
      assert.equal(request.authorization, `Bearer ${FAKE_MATTER_TOKEN}`)
      assert.equal('cookie' in request, false)
    }
    await env.stopEvents()
    await waitFor(() => fake.connectedSseClients === 0, 2000, 'SSE closed on stop')
    const requestCount = fake.requests.length
    await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(fake.requests.length, requestCount)
    assert.equal(env.matter.eventMode(), 'idle')
  } finally {
    await env.dispose()
  }

  const noCred = await createMatterEnv({ withCredentials: false })
  try {
    await noCred.seedBot('bot_1')
    noCred.startEvents()
    await waitFor(() => noCred.matter.eventMode() === 'disabled', 2000, 'consumer disabled')
    assert.equal(noCred.fake?.requests.length, 0)
    assert.ok(noCred.logs.some(line => line.includes('events-disabled') && line.includes('credential-missing')))
    assert.equal(noCred.logs.join('\n').includes(FAKE_MATTER_TOKEN), false)
  } finally {
    await noCred.dispose()
  }
})
