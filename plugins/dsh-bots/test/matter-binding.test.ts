import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMatterEnv, FAKE_MATTER_TOKEN } from './matter-support.ts'

async function expectToolError(promise: Promise<unknown>, code: string, details?: Record<string, unknown>): Promise<any> {
  try {
    await promise
    assert.fail(`expected tool error ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
    if (details !== undefined) {
      const actual = (error as { details?: Record<string, unknown> }).details
      for (const [key, value] of Object.entries(details)) assert.equal(actual?.[key], value, `details.${key}`)
    }
    return error
  }
}

test('activity_promote creates one issue per requestId with act traceability, binds issueId, and switches displayId', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Promote target', description: 'Work body' })
    const id = activity.activityId
    const promoted = await env.callTool('activity_promote', {
      activityId: id,
      expectedRev: 1,
      requestId: 'promo-1',
    })
    assert.equal(promoted.displayId, 'ISS-1')
    assert.equal(promoted.issueId, 'ISS-1')
    assert.equal(promoted.rev, 2)
    assert.equal(promoted.matter?.issueId, 'ISS-1')
    assert.equal(promoted.matter?.rev, 1)
    assert.equal(promoted.matter?.stale, false)
    assert.equal(promoted.matter?.bindingState, 'active')
    assert.equal(typeof promoted.matter?.statusConfirmedAt, 'number')

    const fake = env.fake
    assert.ok(fake !== undefined)
    assert.deepEqual(fake.issueIds(), ['ISS-1'])
    const createCall = fake.mcpCalls.find(call => call.name === 'matter_issue' && call.args.action === 'create')
    assert.equal(createCall?.args.requestId, `activity:${id}:promote`)
    assert.equal(createCall?.args.status, 'todo')
    assert.equal(String(createCall?.args.md).includes(id), true)
    assert.equal(String(createCall?.args.md).includes('#1'), true)
    assert.equal(String(createCall?.args.md).includes('todo'), true)

    const sidecar = await env.activity.requireSidecar(id)
    assert.equal(sidecar.source, 'promote')
    assert.equal(sidecar.issueId, 'ISS-1')
    const events = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(events.some(event => event.activityId === id && event.kind === 'activity/promoted' && event.requestId === 'promo-1'))
    const intents = await env.matter.listIntents({ activityId: id })
    assert.equal(intents.length, 1)
    assert.equal(intents[0]?.kind, 'promote')
    assert.equal(intents[0]?.state, 'confirmed')
    assert.equal(intents[0]?.requestId, `activity:${id}:promote`)
    assert.equal(intents[0]?.attempts, 1)

    // Replay with the same tool requestId returns the cached result without creating another issue.
    const replay = await env.callTool('activity_promote', {
      activityId: id,
      expectedRev: 1,
      requestId: 'promo-1',
    })
    assert.equal(replay.activityId, id)
    assert.equal(fake.issueIds().length, 1)
    assert.equal(fake.createCallsFor('matter_issue'), 1)

    // Already bound activities reject another promote.
    await expectToolError(env.callTool('activity_promote', {
      activityId: id,
      expectedRev: 2,
      requestId: 'promo-2',
    }), 'bots/conflict', { activityId: id, issueId: 'ISS-1' })

    // The board and detail DTO expose issueId/displayId and the Matter projection.
    const board = await env.activity.getBoard()
    const promotedColumn = board.columns.find(column => column.key === 'planned')?.activities.find(item => item.activityId === id)
    assert.equal(promotedColumn?.displayId, 'ISS-1')
    assert.equal(promotedColumn?.matter?.issueId, 'ISS-1')
    const detail = await env.activity.getActivityDetail(id)
    assert.equal(detail.displayId, 'ISS-1')
    assert.equal(detail.matter?.rev, 1)
  } finally {
    await env.dispose()
  }
})

test('activity_promote retries a transient Matter failure with the same intent and requestId', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Retry promote' })
    const id = activity.activityId
    env.fake?.failNextMcp({ tool: 'matter_issue', action: 'create', status: 503 })
    await expectToolError(env.callTool('activity_promote', {
      activityId: id,
      expectedRev: 1,
      requestId: 'promo-retry',
    }), 'bots/upstream-unavailable')
    const pending = await env.matter.listIntents({ activityId: id })
    assert.equal(pending.length, 1)
    assert.equal(pending[0]?.state, 'pending')
    assert.equal(pending[0]?.attempts, 1)
    assert.equal(pending[0]?.errorCode, 'matter/unavailable')
    assert.equal((await env.activity.requireSidecar(id)).issueId, undefined)

    const second = await env.callTool('activity_promote', {
      activityId: id,
      expectedRev: 1,
      requestId: 'promo-retry',
    })
    assert.equal(second.issueId, 'ISS-1')
    const confirmed = await env.matter.listIntents({ activityId: id })
    assert.equal(confirmed.length, 1)
    assert.equal(confirmed[0]?.state, 'confirmed')
    assert.equal(confirmed[0]?.attempts, 2)
    assert.equal(env.fake?.issueIds().length, 1)
  } finally {
    await env.dispose()
  }
})

test('activity_promote degrades explicitly when Matter is unconfigured or the Bot credential is missing', async () => {
  const unconfigured = await createMatterEnv({ fake: false })
  try {
    await unconfigured.seedBot('bot_1')
    const activity = await unconfigured.registerActivity({ title: 'No Matter' })
    await expectToolError(unconfigured.callTool('activity_promote', {
      activityId: activity.activityId,
      expectedRev: 1,
      requestId: 'promo-missing',
    }), 'bots/not-ready', { service: 'matter', reason: 'matter-not-configured' })
    assert.equal((await unconfigured.activity.requireSidecar(activity.activityId)).issueId, undefined)
  } finally {
    await unconfigured.dispose()
  }

  const missingCredential = await createMatterEnv({ withCredentials: false })
  try {
    await missingCredential.seedBot('bot_1')
    const activity = await missingCredential.registerActivity({ title: 'No token' })
    await expectToolError(missingCredential.callTool('activity_promote', {
      activityId: activity.activityId,
      expectedRev: 1,
      requestId: 'promo-no-token',
    }), 'bots/not-ready', { service: 'matter', reason: 'credential-missing', credentialRef: 'MATTER_BOT_PAT' })
    assert.equal((await missingCredential.activity.requireSidecar(activity.activityId)).issueId, undefined)
  } finally {
    await missingCredential.dispose()
  }

  const wrongToken = await createMatterEnv({ credentialToken: 'wrong-fake-token' })
  try {
    await wrongToken.seedBot('bot_1')
    const activity = await wrongToken.registerActivity({ title: 'Wrong token' })
    await expectToolError(wrongToken.callTool('activity_promote', {
      activityId: activity.activityId,
      expectedRev: 1,
      requestId: 'promo-wrong-token',
    }), 'bots/forbidden', { reason: 'matter-unauthorized' })
    assert.equal(envSecretsAbsent(wrongToken), true)
  } finally {
    await wrongToken.dispose()
  }
})

test('activity_adopt creates no-number activities, validates visibility, enforces uniqueness, and allows rebinding after terminal', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Adopt me', 'in_progress', 'Matter body')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-1' })
    assert.equal(adopted.displayId, issue.id)
    assert.equal(adopted.issueId, issue.id)
    assert.equal(adopted.number, undefined)
    assert.equal(adopted.status, 'in_progress')
    assert.equal(adopted.matter?.rev, 1)
    assert.equal(adopted.matter?.stale, false)
    const sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.source, 'adopt')
    assert.equal(sidecar.number, undefined)
    assert.equal(sidecar.ownerSessionId, 'session-home-bot_1')
    assert.equal((await env.matter.listIntents()).length, 0)

    // Replaying the same requestId returns the same Activity.
    const replay = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-1' })
    assert.equal(replay.activityId, adopted.activityId)
    let sidecars = [...env.domain.table('activity_sidecar').entries()].map(([, row]) => row)
    assert.equal(sidecars.length, 1)

    // Missing issues surface as not-found.
    await expectToolError(env.callTool('activity_adopt', { issueId: 'ISS-404', requestId: 'adopt-missing' }), 'bots/not-found', { issueId: 'ISS-404' })

    // A second active Activity for the same issue conflicts.
    await expectToolError(env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-2' }), 'bots/conflict', {
      issueId: issue.id,
      activityId: adopted.activityId,
    })

    // Terminal old Activity keeps issueId for audit; rebinding is allowed and supersedes event handling.
    const settled = await env.transition.settle({
      activityId: adopted.activityId,
      expectedRev: 1,
      outcome: 'canceled',
      evidence: 'superseded',
      requestId: 'settle-old',
    })
    assert.equal(settled.status, 'canceled')
    fake.humanSetStatus(issue.id, 'todo')
    const rebound = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-rebound' })
    assert.notEqual(rebound.activityId, adopted.activityId)
    assert.equal(rebound.status, 'todo')
    const oldSidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(oldSidecar.issueId, issue.id)
    assert.equal(typeof oldSidecar.matterSupersededAt, 'number')
    sidecars = [...env.domain.table('activity_sidecar').entries()].map(([, row]) => row)
    assert.equal(sidecars.length, 2)

    // Same Activity cannot be bound to a second issue.
    await expectToolError(env.callTool('activity_promote', {
      activityId: rebound.activityId,
      expectedRev: 1,
      requestId: 'promote-extra',
    }), 'bots/conflict', { activityId: rebound.activityId, issueId: issue.id })
  } finally {
    await env.dispose()
  }
})

test('bound transition writes Matter status with baseRev, records intents, retries transient failures, and marks conflicts stale without overwrite', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issueA = fake.createIssueDirect('Status A', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issueA.id, requestId: 'adopt-a' })
    const moved = await env.transition.transition({
      activityId: adopted.activityId,
      expectedRev: 1,
      status: 'in_progress',
      requestId: 'tr-a',
    })
    assert.equal(moved.status, 'in_progress')
    assert.equal(moved.rev, 2)
    assert.equal(moved.matter?.rev, 2)
    assert.equal(moved.matter?.stale, false)
    assert.equal(fake.issue(issueA.id)?.status, 'in_progress')
    assert.equal(fake.issue(issueA.id)?.rev, 2)
    const statusCall = fake.mcpCalls.find(call => call.name === 'matter_issue' && call.args.action === 'status')
    assert.deepEqual(statusCall?.args, { action: 'status', issueId: issueA.id, status: 'in_progress', baseRev: 1 })
    const intentsA = await env.matter.listIntents({ activityId: adopted.activityId })
    assert.equal(intentsA.length, 1)
    assert.equal(intentsA[0]?.state, 'confirmed')
    assert.equal(intentsA[0]?.requestId, 'tr-a')
    assert.equal(intentsA[0]?.baseRev, 1)
    assert.equal(intentsA[0]?.attempts, 1)

    // Transient failure leaves a pending intent; the same requestId retries the same row.
    const issueB = fake.createIssueDirect('Status B', 'todo')
    const adoptedB = await env.callTool('activity_adopt', { issueId: issueB.id, requestId: 'adopt-b' })
    fake.failNextMcp({ tool: 'matter_issue', action: 'status', status: 503 })
    await expectToolError(env.transition.transition({
      activityId: adoptedB.activityId,
      expectedRev: 1,
      status: 'in_progress',
      requestId: 'tr-b',
    }), 'bots/upstream-unavailable')
    assert.equal((await env.activity.requireSidecar(adoptedB.activityId)).status, 'todo')
    const pending = await env.matter.listIntents({ activityId: adoptedB.activityId })
    assert.equal(pending.length, 1)
    assert.equal(pending[0]?.state, 'pending')
    assert.equal(pending[0]?.attempts, 1)
    const retried = await env.transition.transition({
      activityId: adoptedB.activityId,
      expectedRev: 1,
      status: 'in_progress',
      requestId: 'tr-b',
    })
    assert.equal(retried.status, 'in_progress')
    assert.equal(retried.matter?.rev, 2)
    const confirmedB = await env.matter.listIntents({ activityId: adoptedB.activityId })
    assert.equal(confirmedB.length, 1)
    assert.equal(confirmedB[0]?.intentId, pending[0]?.intentId)
    assert.equal(confirmedB[0]?.state, 'confirmed')
    assert.equal(confirmedB[0]?.attempts, 2)

    // Conflict marks the intent stale, records an observed event, wakes the Bot, and never overwrites Matter.
    const issueC = fake.createIssueDirect('Status C', 'todo')
    const adoptedC = await env.callTool('activity_adopt', { issueId: issueC.id, requestId: 'adopt-c' })
    fake.humanSetStatus(issueC.id, 'in_review')
    await expectToolError(env.transition.transition({
      activityId: adoptedC.activityId,
      expectedRev: 1,
      status: 'in_progress',
      requestId: 'tr-c',
    }), 'bots/conflict', { issueId: issueC.id, entity: 'issue', activityId: adoptedC.activityId })
    assert.equal(fake.issue(issueC.id)?.status, 'in_review')
    assert.equal(fake.issue(issueC.id)?.rev, 2)
    const staleSidecar = await env.activity.requireSidecar(adoptedC.activityId)
    assert.equal(staleSidecar.status, 'todo')
    assert.equal(staleSidecar.matterStale, true)
    assert.equal(staleSidecar.rev, 2)
    const staleIntent = (await env.matter.listIntents({ activityId: adoptedC.activityId }))[0]
    assert.equal(staleIntent?.state, 'stale')
    assert.equal(staleIntent?.errorCode, 'matter/conflict')
    const detailC = await env.activity.getActivityDetail(adoptedC.activityId)
    assert.equal(detailC.matter?.stale, true)
    const eventsC = [...env.domain.table('activity_events').entries()].map(([, row]) => row).filter(row => row.activityId === adoptedC.activityId)
    assert.ok(eventsC.some(event => event.kind === 'matter/status-observed' && event.requestId === 'tr-c'))
    const outbox = env.outbox()
    assert.equal(outbox.length, 1)
    assert.equal(outbox[0]?.kind, 'matter-event')
    assert.equal(outbox[0]?.state, 'owed')
    assert.equal(String(outbox[0]?.idempotencyKey).startsWith(`matter:stale:${issueC.id}:`), true)

    // Permanent rejection records a failed intent and preserves local state.
    const issueD = fake.createIssueDirect('Status D', 'todo')
    const adoptedD = await env.callTool('activity_adopt', { issueId: issueD.id, requestId: 'adopt-d' })
    fake.failNextMcp({ tool: 'matter_issue', action: 'status', status: 400 })
    await expectToolError(env.transition.transition({
      activityId: adoptedD.activityId,
      expectedRev: 1,
      status: 'in_progress',
      requestId: 'tr-d',
    }), 'bots/invalid')
    const failedSidecar = await env.activity.requireSidecar(adoptedD.activityId)
    assert.equal(failedSidecar.status, 'todo')
    assert.equal(failedSidecar.rev, 1)
    const failedIntent = (await env.matter.listIntents({ activityId: adoptedD.activityId }))[0]
    assert.equal(failedIntent?.state, 'failed')
    assert.equal(failedIntent?.errorCode, 'matter/invalid')
  } finally {
    await env.dispose()
  }
})

test('bound settle enforces Matter close gate with deliverable link or noDeliverableReason', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    // No deliverable and no evidence: explicit gate error, no Matter write.
    const issueA = fake.createIssueDirect('Gate A', 'todo')
    const adoptedA = await env.callTool('activity_adopt', { issueId: issueA.id, requestId: 'adopt-ga' })
    const beforeStatusCalls = fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length
    await expectToolError(env.transition.settle({
      activityId: adoptedA.activityId,
      expectedRev: 1,
      outcome: 'done',
    }), 'bots/locked', { reason: 'matter-deliverable-required' })
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, beforeStatusCalls)
    assert.equal(fake.issue(issueA.id)?.status, 'todo')
    assert.equal((await env.matter.listIntents({ activityId: adoptedA.activityId })).length, 0)

    // Deliverable linked in Matter (rev bumps) allows done without local evidence; no reason sent.
    fake.linkDeliverable(issueA.id)
    assert.equal(fake.issue(issueA.id)?.rev, 2)
    const settledA = await env.transition.settle({
      activityId: adoptedA.activityId,
      expectedRev: 1,
      outcome: 'done',
    })
    assert.equal(settledA.status, 'done')
    assert.equal(settledA.matter?.rev, 3)
    assert.equal(settledA.blocker, null)
    assert.equal(fake.issue(issueA.id)?.status, 'done')
    const doneCall = [...fake.mcpCalls].reverse().find(call => call.name === 'matter_issue' && call.args.action === 'status')
    assert.deepEqual(doneCall?.args, { action: 'status', issueId: issueA.id, status: 'done', baseRev: 2 })
    const settledEvents = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(settledEvents.some(event => event.activityId === adoptedA.activityId && event.kind === 'activity/settled'))

    // A document-link-looking evidence is not silently misused as noDeliverableReason.
    const issueLink = fake.createIssueDirect('Gate Link', 'todo')
    const adoptedLink = await env.callTool('activity_adopt', { issueId: issueLink.id, requestId: 'adopt-glink' })
    await expectToolError(env.transition.settle({
      activityId: adoptedLink.activityId,
      expectedRev: 1,
      outcome: 'done',
      evidence: 'https://matter.example/doc/DOC-7',
      requestId: 'settle-link',
    }), 'bots/locked', { reason: 'matter-deliverable-link-required' })
    assert.equal(fake.issue(issueLink.id)?.status, 'todo')
    assert.equal(fake.issue(issueLink.id)?.noDeliverableReason, undefined)
    assert.equal((await env.matter.listIntents({ activityId: adoptedLink.activityId })).length, 0)

    // No deliverable: evidence is recorded as noDeliverableReason through the real MCP status action.
    const issueB = fake.createIssueDirect('Gate B', 'todo')
    const adoptedB = await env.callTool('activity_adopt', { issueId: issueB.id, requestId: 'adopt-gb' })
    const settledB = await env.transition.settle({
      activityId: adoptedB.activityId,
      expectedRev: 1,
      outcome: 'done',
      evidence: 'No deliverable document exists for this chore',
      requestId: 'settle-b',
    })
    assert.equal(settledB.status, 'done')
    assert.equal(fake.issue(issueB.id)?.noDeliverableReason, 'No deliverable document exists for this chore')
    const reasonCall = [...fake.mcpCalls].reverse().find(call => call.name === 'matter_issue' && call.args.action === 'status')
    assert.equal(reasonCall?.args.noDeliverableReason, 'No deliverable document exists for this chore')

    // Canceled settles need no close gate.
    const issueC = fake.createIssueDirect('Gate C', 'todo')
    const adoptedC = await env.callTool('activity_adopt', { issueId: issueC.id, requestId: 'adopt-gc' })
    const canceled = await env.transition.settle({
      activityId: adoptedC.activityId,
      expectedRev: 1,
      outcome: 'canceled',
    })
    assert.equal(canceled.status, 'canceled')
    assert.equal(fake.issue(issueC.id)?.status, 'canceled')

    // Human status change while local rev is stale (and different) fails stale instead of overwriting.
    const issueD = fake.createIssueDirect('Gate D', 'todo')
    const adoptedD = await env.callTool('activity_adopt', { issueId: issueD.id, requestId: 'adopt-gd' })
    fake.linkDeliverable(issueD.id)
    fake.humanSetStatus(issueD.id, 'canceled')
    await expectToolError(env.transition.settle({
      activityId: adoptedD.activityId,
      expectedRev: 1,
      outcome: 'done',
      evidence: 'late',
      requestId: 'settle-d',
    }), 'bots/conflict', { issueId: issueD.id })
    assert.equal(fake.issue(issueD.id)?.status, 'canceled')
  } finally {
    await env.dispose()
  }
})

test('bound activity_ask projects a comment with stable requestId without changing status; wait stays local; answerBlocker points to Matter', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Ask issue', 'in_progress')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-ask' })
    const statusCallsBefore = fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length
    const asked = await env.callTool('activity_ask', {
      activityId: adopted.activityId,
      expectedRev: 1,
      question: 'Proceed with plan A?',
      options: ['A', 'B'],
      requestId: 'ask-1',
    })
    assert.equal(asked.status, 'in_progress')
    assert.equal(asked.blocker?.kind, 'human')
    assert.equal(asked.blocker?.question, 'Proceed with plan A?')
    assert.deepEqual(asked.blocker?.options, ['A', 'B'])
    assert.equal(typeof asked.blocker?.askEventId, 'string')
    assert.equal(asked.matter?.questionCommentId, 'CMT-1')
    assert.equal(asked.rev, 2)
    assert.equal(fake.issue(issue.id)?.status, 'in_progress')
    assert.equal(fake.issue(issue.id)?.rev, 1)
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, statusCallsBefore)
    assert.equal(fake.commentsFor(issue.id).length, 1)
    const comment = fake.commentsFor(issue.id)[0]
    assert.ok(comment)
    assert.equal(comment.authorId, 'USR-bot')
    assert.equal(comment.md.includes('Proceed with plan A?'), true)
    assert.equal(comment.md.includes('- A'), true)
    const commentCall = fake.mcpCalls.find(call => call.name === 'matter_comment' && call.args.action === 'create')
    assert.equal(commentCall?.args.requestId, `activity:${adopted.activityId}:ask:${String(asked.blocker?.askEventId)}`)
    assert.equal(commentCall?.args.entityKind, 'issue')
    assert.equal(commentCall?.args.entityId, issue.id)

    const sidecar = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(sidecar.questionCommentId, 'CMT-1')
    assert.equal(sidecar.questionCommentAuthorId, 'USR-bot')
    const events = [...env.domain.table('activity_events').entries()].map(([, row]) => row).filter(row => row.activityId === adopted.activityId)
    const blockerSet = events.find(event => event.kind === 'activity/blocker-set')
    assert.equal(blockerSet?.mail, 'owed')
    assert.equal(blockerSet?.eventId, asked.blocker?.askEventId)
    const intents = await env.matter.listIntents({ activityId: adopted.activityId })
    assert.equal(intents.length, 1)
    assert.equal(intents[0]?.kind, 'comment')
    assert.equal(intents[0]?.state, 'confirmed')
    assert.equal(intents[0]?.commentId, 'CMT-1')
    assert.equal(intents[0]?.requestId, `activity:${adopted.activityId}:ask:${String(asked.blocker?.askEventId)}`)

    // Replay with the same requestId is idempotent and does not post a second comment.
    const replay = await env.callTool('activity_ask', {
      activityId: adopted.activityId,
      expectedRev: 1,
      question: 'Proceed with plan A?',
      options: ['A', 'B'],
      requestId: 'ask-1',
    })
    assert.equal(replay.activityId, adopted.activityId)
    assert.equal(fake.commentsFor(issue.id).length, 1)

    // Bound blocker cannot be answered locally through the Remote.
    await expectToolError(env.transition.answerBlocker({
      requestId: 'local-answer',
      activityId: adopted.activityId,
      expectedRev: 2,
      askEventId: String(asked.blocker?.askEventId),
      answer: { kind: 'choice', value: 'A' },
    }), 'bots/blocker-in-matter', { activityId: adopted.activityId })

    // External blocker waits remain local and are not projected into Matter.
    const issueWait = fake.createIssueDirect('Wait issue', 'todo')
    const adoptedWait = await env.callTool('activity_adopt', { issueId: issueWait.id, requestId: 'adopt-wait' })
    const mcpBefore = fake.mcpCalls.length
    const commentCreatesBefore = fake.commentsFor(issueWait.id).length
    const waited = await env.callTool('activity_wait', {
      activityId: adoptedWait.activityId,
      expectedRev: 1,
      reason: 'Waiting for CI',
      wakeRef: 'ci:1',
      requestId: 'wait-1',
    })
    assert.equal(waited.blocker?.kind, 'external')
    assert.equal(waited.blocker?.reason, 'Waiting for CI')
    assert.equal(waited.status, 'todo')
    assert.equal(fake.mcpCalls.length, mcpBefore)
    assert.equal(fake.commentsFor(issueWait.id).length, commentCreatesBefore)
    const waitEvents = [...env.domain.table('activity_events').entries()].map(([, row]) => row).filter(row => row.activityId === adoptedWait.activityId)
    assert.equal(waitEvents.at(-1)?.kind, 'activity/blocker-set')
    assert.equal(waitEvents.at(-1)?.mail, 'none')
  } finally {
    await env.dispose()
  }
})

test('bound ask keeps a pending comment intent on transient failure and retries with the same requestId', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Ask retry', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-ask-retry' })
    fake.failNextMcp({ tool: 'matter_comment', action: 'create', status: 503 })
    await expectToolError(env.callTool('activity_ask', {
      activityId: adopted.activityId,
      expectedRev: 1,
      question: 'Retry question?',
      requestId: 'ask-retry',
    }), 'bots/upstream-unavailable')
    const afterFailure = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(afterFailure.blocker?.kind, 'human')
    assert.equal(afterFailure.questionCommentId, undefined)
    const pending = await env.matter.listIntents({ activityId: adopted.activityId })
    assert.equal(pending.length, 1)
    assert.equal(pending[0]?.state, 'pending')
    assert.equal(pending[0]?.attempts, 1)

    const retried = await env.matter.retryPendingIntents()
    assert.equal(retried.confirmed, 1)
    const healed = await env.activity.requireSidecar(adopted.activityId)
    assert.equal(healed.questionCommentId, 'CMT-1')
    const confirmed = await env.matter.listIntents({ activityId: adopted.activityId })
    assert.equal(confirmed[0]?.state, 'confirmed')
    assert.equal(confirmed[0]?.attempts, 2)
    assert.equal(confirmed[0]?.commentId, 'CMT-1')
    assert.equal(fake.commentsFor(issue.id).length, 1)
  } finally {
    await env.dispose()
  }
})

test('bound blocker-only transitions stay local or project human questions without status writes', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Blocker-only issue', 'todo')
    const adopted = await env.callTool('activity_adopt', { issueId: issue.id, requestId: 'adopt-blocker' })
    const statusCallsBefore = fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length
    const external = await env.transition.transition({
      activityId: adopted.activityId,
      expectedRev: 1,
      blocker: { kind: 'external', reason: 'Waiting for CI' },
      requestId: 'blocker-ext',
    })
    assert.equal(external.status, 'todo')
    assert.equal(external.blocker?.kind, 'external')
    assert.equal(external.blocker?.reason, 'Waiting for CI')
    assert.equal(external.rev, 2)
    assert.equal(fake.issue(issue.id)?.rev, 1)
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, statusCallsBefore)
    assert.equal(fake.commentsFor(issue.id).length, 0)

    const cleared = await env.transition.transition({
      activityId: adopted.activityId,
      expectedRev: 2,
      blocker: null,
      requestId: 'blocker-clear',
    })
    assert.equal(cleared.blocker, null)
    assert.equal(cleared.rev, 3)
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, statusCallsBefore)

    const human = await env.transition.transition({
      activityId: adopted.activityId,
      expectedRev: 3,
      blocker: { kind: 'human', question: 'Transition question?', options: ['Yes', 'No'] },
      requestId: 'blocker-human',
    })
    assert.equal(human.blocker?.kind, 'human')
    assert.equal(typeof human.blocker?.askEventId, 'string')
    assert.equal(human.matter?.questionCommentId, 'CMT-1')
    assert.equal(human.status, 'todo')
    assert.equal(human.rev, 4)
    const comment = fake.commentsFor(issue.id)[0]
    assert.ok(comment)
    assert.equal(comment.md.includes('Transition question?'), true)
    const commentCall = fake.mcpCalls.find(call => call.name === 'matter_comment' && call.args.action === 'create')
    assert.equal(commentCall?.args.requestId, `activity:${adopted.activityId}:ask:${String(human.blocker?.askEventId)}`)
    assert.equal(fake.mcpCalls.filter(call => call.name === 'matter_issue' && call.args.action === 'status').length, statusCallsBefore)
  } finally {
    await env.dispose()
  }
})

function envSecretsAbsent(env: { readonly logs: readonly string[]; readonly domain: { table(name: string): { entries(): Iterable<[string, unknown]> } } }): boolean {
  const rows: unknown[] = []
  for (const table of ['activity_sidecar', 'activity_events', 'matter_intents', 'mail_outbox', 'idempotency_keys', 'bots', 'bot_events']) {
    for (const [key, value] of env.domain.table(table).entries()) rows.push([key, value])
  }
  const serialized = JSON.stringify(rows) + env.logs.join('\n')
  return serialized.includes(FAKE_MATTER_TOKEN) === false && serialized.includes('wrong-fake-token') === false
}
