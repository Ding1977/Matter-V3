import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapExecution } from './activity-support.ts'
import { createMatterEnv, FAKE_MATTER_TOKEN, waitFor } from './matter-support.ts'
import type { ActivityExecutionDto } from '../src/shared/remote-types.ts'

function activeExecution(): ActivityExecutionDto {
  return { kind: 'plan', sessionId: 's', treeId: 't', rootTaskId: 'r', rollup: 'active' }
}

test('SSE comment reply clears a bound blocker, ignores the Bot own comment, bounds the excerpt, wakes the Bot, and replays idempotently', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5, wake: { pollMs: 10_000 } })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Comment answer', 'in_progress')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-comment' })
    env.startEvents()
    await waitFor(() => fake.sseConnections >= 1 && fake.connectedSseClients === 1, 2000, 'SSE connected')

    const asked = await env.callTool('activity_ask', {
      activityId: adopted.activityId,
      expectedRev: 1,
      question: 'Which option?',
      options: ['A', 'B'],
      requestId: 'ask-comment',
    })
    const questionCommentId = String(asked.matter?.questionCommentId)
    assert.equal(questionCommentId, 'CMT-1')
    const ownCommentEvent = fake.eventsSoFar().find(event => event.type === 'comment/created')
    assert.ok(ownCommentEvent)
    await waitFor(() => env.domain.global.get().matterEventsCursor >= ownCommentEvent.seq, 2000, 'own comment cursor')
    let sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.blocker?.kind, 'human')
    assert.equal(sidecar.questionCommentId, questionCommentId)
    const eventsBeforeAnswer = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.equal(eventsBeforeAnswer.some(event => event.kind === 'activity/blocker-cleared'), false)

    const tail = 'SECRET-TAIL-' + 'z'.repeat(2000)
    const md = `Use option A. ${'x'.repeat(1200)} ${tail}`
    const comment = fake.humanComment(issue.id, md, questionCommentId)
    const answerEvent = fake.eventsSoFar().find(event => event.type === 'comment/created' && event.fields?.commentId?.to === comment.id)
    assert.ok(answerEvent)
    await waitFor(async () => {
      const current = await env.activity.getActivityDetail(adopted.activityId)
      return current.blocker === null && env.domain.global.get().matterEventsCursor >= answerEvent.seq
    }, 2000, 'comment answer processed')
    sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.blocker, null)
    assert.equal(sidecar.status, 'in_progress')
    assert.equal(sidecar.matterRev, 1)
    const eventsAfter = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    const clearedEvents = eventsAfter.filter(event => event.kind === 'activity/blocker-cleared' && event.activityId === adopted.activityId)
    assert.equal(clearedEvents.length, 1)
    const cleared = clearedEvents[0]
    assert.equal(cleared?.actor.kind, 'external')
    assert.equal(cleared?.actor.id, 'USR-human')
    assert.equal(cleared?.requestId, `comment:${comment.id}`)
    assert.equal(cleared?.mail, 'none')
    assert.equal(String(cleared?.summary).includes('Use option A.'), true)
    assert.equal(String(cleared?.summary).includes('SECRET-TAIL'), false)
    assert.ok(Buffer.byteLength(String(cleared?.summary), 'utf8') <= 4096)

    const outbox = env.outbox()
    const answerOutbox = outbox.find(row => row.idempotencyKey === `comment:${comment.id}`)
    assert.ok(answerOutbox)
    assert.equal(answerOutbox.kind, 'question-answered')
    const digest = answerOutbox.digestItem as { fact: string; idempotencyKey: string }
    assert.equal(digest.idempotencyKey, `comment:${comment.id}`)
    assert.equal(digest.fact.includes('Use option A.'), true)
    assert.equal(digest.fact.includes('SECRET-TAIL'), false)
    assert.ok(Buffer.byteLength(digest.fact, 'utf8') <= 1024)

    const client = await env.matter.getClient()
    const replayFrame = {
      seq: answerEvent.seq,
      type: 'comment/created',
      entityKind: 'issue',
      entityId: issue.id,
      rev: undefined,
      actorId: 'USR-human',
      at: Date.now(),
      fields: { commentId: { to: comment.id } },
    }
    const outboxCount = env.outbox().length
    await env.matter.processFrame(client, replayFrame)
    assert.equal(env.outbox().length, outboxCount)
    assert.equal([...env.domain.table('activity_events').entries()].filter(([, row]) => row.kind === 'activity/blocker-cleared').length, 1)

    await env.wake.tick()
    assert.equal(env.delivered.length, 1)
    const message = JSON.stringify(env.delivered[0]?.message)
    assert.equal(message.includes(`comment:${comment.id}`), true)
    assert.equal(message.includes('NO_REPLY'), true)
    assert.equal(message.includes('SECRET-TAIL'), false)
    assert.equal(env.logs.join('\n').includes(FAKE_MATTER_TOKEN), false)
    assert.equal(JSON.stringify(env.outbox()).includes(FAKE_MATTER_TOKEN), false)
    assert.equal(JSON.stringify(eventsAfter).includes(FAKE_MATTER_TOKEN), false)
    assert.equal(JSON.stringify(eventsAfter).includes('SECRET-TAIL'), false)
  } finally {
    await env.dispose()
  }
})

test('SSE issue/status rereads Matter authority, updates cache, wakes the Bot, and flags blocker/execution inconsistencies', async () => {
  const executions = new Map<string, ActivityExecutionDto | null>()
  const env = await createMatterEnv({
    execution: mapExecution(executions),
    reconnectBaseMs: 3,
    reconnectMaxMs: 12,
    rng: () => 0.5,
    wake: { pollMs: 10_000 },
  })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Status observed', 'in_progress')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-status' })
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')

    fake.linkDeliverable(issue.id)
    const revisionBefore = env.domain.global.get().revision
    fake.humanSetStatus(issue.id, 'done')
    const event = fake.eventsSoFar().find(item => item.type === 'issue/status')
    assert.ok(event)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adopted.activityId)
      const rows = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      return current.status === 'done' && rows.some(row => row.kind === 'matter/status-observed' && row.activityId === adopted.activityId)
        && env.domain.global.get().revision > revisionBefore
        && env.outbox().some(row => row.idempotencyKey === `issue:${issue.id}:rev:${String(event.rev)}`)
    }, 2000, 'status observed')
    const sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.matterRev, event.rev)
    assert.equal(sidecar.matterStale, false)
    assert.equal(sidecar.blocker, null)
    assert.equal(sidecar.rev, 2)
    assert.ok(env.domain.global.get().revision > revisionBefore)
    const observed = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      .find(row => row.kind === 'matter/status-observed' && row.activityId === adopted.activityId)
    assert.ok(observed)
    assert.equal(observed.actor.kind, 'external')
    assert.equal(observed.actor.id, 'USR-human')
    assert.equal(String(observed.summary).includes('status=done'), true)
    const wake = env.outbox().find(row => row.idempotencyKey === `issue:${issue.id}:rev:${String(event.rev)}`)
    assert.ok(wake)
    assert.equal(wake.kind, 'matter-event')
    assert.equal(String((wake.digestItem as { fact: string }).fact).includes('done'), true)

    const client = await env.matter.getClient()
    const eventsCount = [...env.domain.table('activity_events').entries()].length
    const outboxCount = env.outbox().length
    await env.matter.processFrame(client, {
      seq: event.seq,
      type: 'issue/status',
      entityKind: 'issue',
      entityId: issue.id,
      rev: event.rev,
      actorId: 'USR-human',
      at: event.at,
      fields: event.fields,
    })
    assert.equal([...env.domain.table('activity_events').entries()].length, eventsCount)
    assert.equal(env.outbox().length, outboxCount)

    const issueB = fake.createIssueDirect('Inconsistent done', 'in_progress')
    const adoptedB = await env.callTool('activity_adopt', { issueId: issueB.id, requestId: 'adopt-inconsistent' })
    executions.set(adoptedB.activityId, activeExecution())
    await env.callTool('activity_ask', {
      activityId: adoptedB.activityId,
      expectedRev: 1,
      question: 'Still pending?',
      requestId: 'ask-inconsistent',
    })
    const statusCallsBefore = fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length
    fake.linkDeliverable(issueB.id)
    fake.humanSetStatus(issueB.id, 'done')
    const eventB = fake.eventsSoFar().filter(item => item.type === 'issue/status').at(-1)
    assert.ok(eventB)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adoptedB.activityId)
      const rows = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      return current.status === 'done' && rows.some(row => row.kind === 'matter/status-observed' && row.activityId === adoptedB.activityId)
        && env.outbox().some(row => row.idempotencyKey === `issue:${issueB.id}:rev:${String(eventB.rev)}`)
    }, 2000, 'inconsistent status observed')
    const sidecarB = await env.activity.requireSidecar(adoptedB.activityId)
    assert.equal(sidecarB.status, 'done')
    assert.equal(sidecarB.blocker?.kind, 'human')
    assert.equal(sidecarB.matterRev, eventB.rev)
    assert.equal(fake.issue(issueB.id)?.status, 'done')
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, statusCallsBefore)
    const observedB = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      .filter(row => row.kind === 'matter/status-observed' && row.activityId === adoptedB.activityId)
      .at(-1)
    assert.ok(observedB)
    assert.equal(String(observedB.summary).includes('execution-unsettled(执行未收尾)'), true)
    assert.equal(String(observedB.summary).includes('blocker-unsettled(有 blocker 未清)'), true)
    const wakeB = env.outbox().find(row => row.idempotencyKey === `issue:${issueB.id}:rev:${String(eventB.rev)}`)
    assert.ok(wakeB)
    const factB = String((wakeB.digestItem as { fact: string }).fact)
    assert.equal(factB.includes('执行未收尾'), true)
    assert.equal(factB.includes('有 blocker 未清'), true)
  } finally {
    await env.dispose()
  }
})

test('SSE trashed/restored marks binding invalid and active again without unbinding', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Trash binding', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-trash' })
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')

    fake.humanTrash(issue.id)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adopted.activityId)
      const notes = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
        .filter(row => row.kind === 'activity/note' && row.activityId === adopted.activityId)
      return current.matterBindingState === 'trashed' && notes.length === 1
    }, 2000, 'trash observed')
    let sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.issueId, issue.id)
    assert.equal(sidecar.matterSupersededAt, undefined)
    let detail = await env.activity.getActivityDetail(adopted.activityId)
    assert.equal(detail.matter?.bindingState, 'trashed')
    assert.equal(detail.displayId, issue.id)
    let notes = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      .filter(row => row.kind === 'activity/note' && row.activityId === adopted.activityId)
    assert.equal(notes.length, 1)
    assert.equal(String(notes[0]?.summary).includes('trashed'), true)
    assert.equal(String(notes[0]?.summary).includes('not unbound'), true)

    fake.humanRestore(issue.id)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adopted.activityId)
      const notes = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
        .filter(row => row.kind === 'activity/note' && row.activityId === adopted.activityId)
      return current.matterBindingState === 'active' && notes.length === 2
    }, 2000, 'restore observed')
    sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.issueId, issue.id)
    assert.equal(sidecar.matterRev, fake.issue(issue.id)?.rev)
    assert.equal(sidecar.status, fake.issue(issue.id)?.status)
    detail = await env.activity.getActivityDetail(adopted.activityId)
    assert.equal(detail.matter?.bindingState, 'active')
    notes = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      .filter(row => row.kind === 'activity/note' && row.activityId === adopted.activityId)
    assert.equal(notes.length, 2)
    assert.equal(String(notes.at(-1)?.summary).includes('restored'), true)
  } finally {
    await env.dispose()
  }
})

test('SSE unrelated events advance the persisted cursor without touching bound projections', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Cursor issue', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-cursor' })
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    const beforeSidecar = await env.activity.requireSidecar(adopted.activityId)
    const beforeEvents = [...env.domain.table('activity_events').entries()].length
    const beforeOutbox = env.outbox().length
    const unrelatedSeq = fake.emit('issue/status', 'issue', 'ISS-99999', { actorId: 'USR-human', rev: 2, fields: { status: { from: 'todo', to: 'done' } } })
    const channelSeq = fake.emit('channel/message', 'channel', 'CHN-1', { actorId: 'USR-human' })
    const lastSeq = Math.max(unrelatedSeq, channelSeq)
    await waitFor(() => env.domain.global.get().matterEventsCursor >= lastSeq, 2000, 'cursor advanced over unrelated events')
    assert.equal((await env.activity.requireSidecar(adopted.activityId)).rev, beforeSidecar.rev)
    assert.equal([...env.domain.table('activity_events').entries()].length, beforeEvents)
    assert.equal(env.outbox().length, beforeOutbox)
  } finally {
    await env.dispose()
  }
})

test('SSE reset frame resets the cursor, rebuilds bound projections by full reread, and clears stale', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 3, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Reset issue', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-reset' })
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    fake.humanSetStatusSilent(issue.id, 'in_progress')
    assert.equal(fake.issue(issue.id)?.rev, 2)
    assert.equal(fake.sendReset(), 1)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adopted.activityId)
      const rows = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
      return current.status === 'in_progress' && current.matterRev === 2 && current.matterStale === false
        && env.domain.global.get().matterEventsCursor === 0
        && rows.some(row => row.kind === 'matter/status-observed' && row.activityId === adopted.activityId
          && String(row.summary).includes('reconciled issue'))
        && env.outbox().some(row => row.idempotencyKey === `issue:${issue.id}:rev:2`)
    }, 2000, 'reset reconciliation')
    const sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.status, 'in_progress')
    assert.equal(sidecar.matterRev, 2)
    assert.equal(sidecar.matterStale, false)
    assert.equal(env.domain.global.get().matterEventsCursor, 0)
    const events = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(events.some(event => event.kind === 'matter/status-observed' && event.activityId === adopted.activityId
      && String(event.summary).includes('reconciled issue')))
    const wake = env.outbox().find(row => row.idempotencyKey === `issue:${issue.id}:rev:2`)
    assert.ok(wake)
  } finally {
    await env.dispose()
  }
})

test('unreachable SSE marks bound projections stale and recovery rereads to clear stale', async () => {
  const env = await createMatterEnv({ reconnectBaseMs: 4, reconnectMaxMs: 12, rng: () => 0.5 })
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Stale issue', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-stale' })
    env.startEvents()
    await waitFor(() => fake.connectedSseClients === 1, 2000, 'SSE connected')
    fake.setSseStatus(503)
    fake.closeStreams()
    await waitFor(async () => (await env.activity.requireSidecar(adopted.activityId)).matterStale === true, 2000, 'stale marked')
    const staleDetail = await env.activity.getActivityDetail(adopted.activityId)
    assert.equal(staleDetail.matter?.stale, true)
    await waitFor(() => env.logs.some(line => line.includes('sse-reconnect') || line.includes('sse-closed-reconnect')), 2000, 'reconnect log')
    fake.humanSetStatusSilent(issue.id, 'in_progress')
    fake.setSseStatus(undefined)
    await waitFor(async () => {
      const current = await env.activity.requireSidecar(adopted.activityId)
      return current.matterStale === false && current.status === 'in_progress'
        && fake.sseConnections >= 2 && fake.connectedSseClients === 1
    }, 3000, 'stale cleared by recovery')
    const recovered = await env.activity.getActivityDetail(adopted.activityId)
    assert.equal(recovered.matter?.stale, false)
    assert.equal(recovered.status, 'in_progress')
    assert.ok(fake.sseConnections >= 2)
  } finally {
    await env.dispose()
  }
})

test('SSE unsupported falls back to matter_watch/poll; poll unavailable falls back to timed full reread', async () => {
  const pollEnv = await createMatterEnv({ fake: { sseStatus: 405 }, matter: { pollFallbackMs: 5 } })
  try {
    await pollEnv.seedBot('bot_1')
    const fake = pollEnv.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Poll issue', 'todo')
    const adopted = await pollEnv.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-poll' })
    pollEnv.startEvents()
    await waitFor(() => pollEnv.matter.eventMode() === 'poll', 2000, 'poll mode')
    fake.humanSetStatus(issue.id, 'in_progress')
    const statusEvent = fake.eventsSoFar().find(event => event.type === 'issue/status')
    assert.ok(statusEvent)
    await waitFor(async () => {
      const current = await pollEnv.activity.requireSidecar(adopted.activityId)
      return current.status === 'in_progress' && pollEnv.domain.global.get().matterEventsCursor >= statusEvent.seq
    }, 2000, 'poll processed status')
    assert.equal(pollEnv.matter.eventMode(), 'poll')
    assert.ok(fake.mcpCalls.some(call => call.name === 'matter_watch' && call.args.action === 'poll'))
  } finally {
    await pollEnv.dispose()
  }

  const rereadEnv = await createMatterEnv({ fake: { sseStatus: 405, pollMode: 'unsupported' }, matter: { pollFallbackMs: 4 } })
  try {
    await rereadEnv.seedBot('bot_1')
    const fake = rereadEnv.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Reread issue', 'todo')
    const adopted = await rereadEnv.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-reread' })
    rereadEnv.startEvents()
    await waitFor(() => rereadEnv.matter.eventMode() === 'reread', 2000, 'reread mode')
    fake.humanSetStatusSilent(issue.id, 'in_progress')
    await waitFor(async () => {
      const current = await rereadEnv.activity.requireSidecar(adopted.activityId)
      const rows = [...rereadEnv.domain.table('activity_events').entries()].map(([, row]) => row)
      return current.status === 'in_progress' && rows.some(row => row.kind === 'matter/status-observed' && row.activityId === adopted.activityId
        && String(row.summary).includes('reconciled issue'))
    }, 2000, 'reread reconciled')
    const events = [...rereadEnv.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(events.some(event => event.kind === 'matter/status-observed' && event.activityId === adopted.activityId
      && String(event.summary).includes('reconciled issue')))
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
    const issue = fake.createIssueDirect('Stop issue', 'todo')
    await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-stop' })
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
