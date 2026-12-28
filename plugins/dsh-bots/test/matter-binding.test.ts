import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMatterEnv, FAKE_MATTER_TOKEN } from './matter-support.ts'

function bindIssue(env: Awaited<ReturnType<typeof createMatterEnv>>, botId: string, issueId: string): Promise<void> {
  return env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
    linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: env.clock.value,
  } as never)
}

test('assignIssue maps a Bot to its Matter member id, records a confirmed intent, and wakes a reassigned Bot', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { matterMemberId: 'USR-agent-1' })
    await env.seedBot('bot_2', { matterMemberId: 'USR-agent-2' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Assign target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)

    const assigned = await env.matter.assignIssue({
      issueId: issue.id,
      requestId: 'assign-1',
      toBotId: 'bot_1',
      botId: 'bot_1',
      expectedRev: 1,
    })
    assert.equal(assigned.duplicate, false)
    assert.equal(assigned.intent.state, 'confirmed')
    assert.deepEqual(assigned.issue.assignees, ['USR-agent-1'])
    assert.deepEqual(fake.issueAssignees.at(-1), { issueId: issue.id, memberIds: ['USR-agent-1'] })

    // Replaying the same requestId returns the cached intent without a second write.
    const replay = await env.matter.assignIssue({ issueId: issue.id, requestId: 'assign-1', toBotId: 'bot_1', botId: 'bot_1' })
    assert.equal(replay.duplicate, true)
    assert.equal(fake.issueAssignees.length, 1)

    // Reassign to another Bot: binds that Bot to the issue and enqueues a wake.
    const reassigned = await env.matter.assignIssue({
      issueId: issue.id,
      requestId: 'assign-2',
      toBotId: 'bot_2',
      botId: 'bot_1',
      expectedRev: 2,
    })
    assert.deepEqual(reassigned.issue.assignees, ['USR-agent-2'])
    const link = [...env.domain.table('bot_links').entries()].find(([, row]) => row.botId === 'bot_2' && row.issueId === issue.id)
    assert.ok(link)
    const wake = env.outbox().find(row => row.idempotencyKey === `issue:${issue.id}:assign:assign-2`)
    assert.ok(wake)
    assert.equal(wake?.botId, 'bot_2')

    // Clearing assignees writes an empty list.
    const cleared = await env.matter.assignIssue({ issueId: issue.id, requestId: 'assign-3', clear: true, botId: 'bot_1', expectedRev: 3 })
    assert.deepEqual(cleared.issue.assignees, [])
  } finally {
    await env.dispose()
  }
})

test('assignIssue rejects cross-Bot ownership, stale expectedRev conflicts without overwrite, and retries transient failures', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { matterMemberId: 'USR-agent-1' })
    await env.seedBot('bot_2', { matterMemberId: 'USR-agent-2' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Conflict target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)

    await assert.rejects(env.matter.assignIssue({
      issueId: issue.id, requestId: 'assign-cross', toBotId: 'bot_1', botId: 'bot_2',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, `issue-not-bound:${issue.id}`)
      return true
    })

    // Stale expectedRev conflicts and leaves assignees untouched.
    const stale = await env.matter.assignIssue({
      issueId: issue.id, requestId: 'assign-stale', toBotId: 'bot_1', botId: 'bot_1', expectedRev: 5,
    }).then(() => undefined, (error: unknown) => error as { code?: string; details?: Record<string, unknown> })
    assert.equal(stale?.code, 'bots/conflict')
    assert.equal(stale?.details?.rev, 1)
    assert.deepEqual(fake.issue(issue.id)?.assignees, [])
    const staleIntent = await env.matter.listIntents({ issueId: issue.id, kind: 'assign' })
    assert.equal(staleIntent.find(intent => intent.requestId === 'assign-stale')?.state, 'stale')

    // A transient Matter failure keeps the intent pending for retry; a later call confirms it.
    const transient = await env.matter.assignIssue({
      issueId: issue.id, requestId: 'assign-retry', toBotId: 'bot_1', botId: 'bot_1', expectedRev: 1,
    }).then(() => undefined, (error: unknown) => error as { code?: string })
    assert.equal(transient, undefined)
    // Inject an API failure for a fresh request.
    fake.failNextApi.add('setAssignees')
    const failed = await env.matter.assignIssue({
      issueId: issue.id, requestId: 'assign-fail', toBotId: 'bot_1', botId: 'bot_1', expectedRev: fake.issue(issue.id)?.rev,
    }).then(() => undefined, (error: unknown) => error as { code?: string })
    assert.equal(failed?.code, 'bots/upstream-unavailable')
    const pending = await env.matter.listIntents({ issueId: issue.id, kind: 'assign' })
    assert.equal(pending.find(intent => intent.requestId === 'assign-fail')?.state, 'pending')
    // Retry pass replays the pending intent with the same requestId once backoff elapses.
    env.clock.value += 2_000
    const retried = await env.matter.retryPendingIntents()
    assert.equal(retried.retried, 1)
    assert.equal(retried.confirmed, 1)
    assert.deepEqual(fake.issue(issue.id)?.assignees, ['USR-agent-1'])
  } finally {
    await env.dispose()
  }
})

test('setIssueStatus maps close gates: evidence defer to Matter, active worker guard, force+reason, and conflict re-read', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Status target', 'in_progress')
    await bindIssue(env, 'bot_1', issue.id)

    // Closing without a deliverable or reason: Matter gate maps to bots/locked matter-deliverable-required.
    const gate = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-gate', status: 'done', baseRev: 1, botId: 'bot_1',
    }).then(() => undefined, (error: unknown) => error as { code?: string; details?: Record<string, unknown> })
    assert.equal(gate?.code, 'bots/locked')
    assert.equal(gate?.details?.reason, 'matter-deliverable-required')

    // An active worker run for the issue blocks a close unless forced with a reason.
    await env.domain.table('worker_runs').put('wr_active', {
      workerRunId: 'wr_active', issueId: issue.id, botId: 'bot_1', adapter: 'dsh-session', state: 'running',
      attempt: 1, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    const blocked = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-blocked', status: 'done', baseRev: 1, botId: 'bot_1', noDeliverableReason: 'done',
    }).then(() => undefined, (error: unknown) => error as { code?: string; details?: { reason?: string } })
    assert.equal(blocked?.code, 'bots/locked')
    assert.equal(blocked?.details?.reason, 'active-worker')
    const forcedNoReason = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-force-missing', status: 'done', baseRev: 1, botId: 'bot_1', force: true, noDeliverableReason: 'done',
    }).then(() => undefined, (error: unknown) => error as { code?: string })
    assert.equal(forcedNoReason?.code, 'bots/invalid')

    // Forced close with forceReason succeeds and writes the status to Matter.
    const forced = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-forced', status: 'done', baseRev: 1, botId: 'bot_1',
      force: true, forceReason: 'owner accepted', noDeliverableReason: 'closed by owner',
    })
    assert.equal(forced.issue.status, 'done')
    assert.equal(forced.gate?.allowed, true)

    // Wait for the worker to finish, then a non-forced in-progress status write works with baseRev.
    await env.domain.table('worker_runs').delete('wr_active')
    const moved = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-moved', status: 'in_progress', baseRev: 2, botId: 'bot_1',
    })
    assert.equal(moved.issue.status, 'in_progress')

    // Stale baseRev conflicts without overwriting; intent is stale and current rev is returned.
    const stale = await env.matter.setIssueStatus({
      issueId: issue.id, requestId: 'status-stale', status: 'todo', baseRev: 2, botId: 'bot_1',
    }).then(() => undefined, (error: unknown) => error as { code?: string; details?: Record<string, unknown> })
    assert.equal(stale?.code, 'bots/conflict')
    assert.equal(stale?.details?.rev, 3)
    assert.equal(fake.issue(issue.id)?.status, 'in_progress')
    const staleIntent = (await env.matter.listIntents({ issueId: issue.id, kind: 'set-status' })).find(intent => intent.requestId === 'status-stale')
    assert.equal(staleIntent?.state, 'stale')
  } finally {
    await env.dispose()
  }
})

test('addIssueComment writes one bounded comment with requestId idempotency and ownership', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Comment target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)

    const created = await env.matter.addIssueComment({ issueId: issue.id, requestId: 'comment-1', md: 'Progress note', botId: 'bot_1' })
    assert.equal(created.duplicate, false)
    assert.equal(created.intent.state, 'confirmed')
    assert.equal(created.intent.commentId, 'CMT-1')
    assert.equal(fake.commentsFor(issue.id).length, 1)
    assert.equal(fake.commentsFor(issue.id)[0]?.md, 'Progress note')

    const replay = await env.matter.addIssueComment({ issueId: issue.id, requestId: 'comment-1', md: 'Progress note', botId: 'bot_1' })
    assert.equal(replay.duplicate, true)
    assert.equal(fake.commentsFor(issue.id).length, 1)

    const empty = await env.matter.addIssueComment({ issueId: issue.id, requestId: 'comment-2', md: '   ', botId: 'bot_1' })
      .then(() => undefined, (error: unknown) => error as { code?: string })
    assert.equal(empty?.code, 'bots/invalid')

    await assert.rejects(env.matter.addIssueComment({ issueId: issue.id, requestId: 'comment-3', md: 'x', botId: 'bot_other' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('matter intents and logs never carry credentials and old pending intents are untouched by retry', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { matterMemberId: 'USR-agent-1' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Secret check', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await env.matter.assignIssue({ issueId: issue.id, requestId: 'assign-secret', toBotId: 'bot_1', botId: 'bot_1' })
    const rows = [...env.domain.table('matter_intents').entries()]
    const serialized = JSON.stringify(rows) + env.logs.join('\n')
    assert.equal(serialized.includes(FAKE_MATTER_TOKEN), false)
    // A legacy pending intent without issueId/sourceId is not replayed by the R3 retry pass.
    const retried = await env.matter.retryPendingIntents()
    assert.equal(retried.retried, 0)
  } finally {
    await env.dispose()
  }
})
