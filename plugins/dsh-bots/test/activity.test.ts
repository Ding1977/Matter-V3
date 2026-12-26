import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BotRegistry } from '../src/host/registry.ts'
import {
  boardColumnOf,
  displayIdOf,
  truncateSummaryBytes,
  type ActivitySidecarRecord,
} from '../src/host/activity.ts'
import {
  ACTIVITY_STATUSES,
  isLegalActivityCombination,
  isLegalStatusBlockerCombination,
  type BlockerKind,
} from '../src/host/transition.ts'
import { deriveExecution, extractTimelineRoots } from '../src/host/execution.ts'
import { ActivityRegistrar } from '../src/host/registrar.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { dshBotsDomain } from '../src/host/domain.ts'
import type { ActivityExecutionDto, ActivityStatus } from '../src/shared/remote-types.ts'
import { createActivityEnv, mapExecution } from './activity-support.ts'
import { createStorageHarness } from './support.ts'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { BotActivity } from '../src/host/activity.ts'
import { BotTransition } from '../src/host/transition.ts'
import { TimelineExecutionReader } from '../src/host/execution.ts'

async function expectRemoteError(
  promise: Promise<unknown>,
  code: string,
  details?: Record<string, unknown>,
): Promise<void> {
  try {
    await promise
    assert.fail(`expected rejection ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
    if (details !== undefined) {
      const actual = (error as { details?: unknown }).details
      if (actual !== undefined) assert.deepEqual(actual, details)
    }
  }
}

function executionDto(rollup: ActivityExecutionDto['rollup']): ActivityExecutionDto {
  return {
    kind: 'plan',
    sessionId: 'session-home-bot_1',
    treeId: 'tree-1',
    rootTaskId: 'root-1',
    rollup,
  }
}

test('§8.5 guards allow exactly 13 blocker combinations and enforce execution constraints', () => {
  const blockers: BlockerKind[] = [null, 'human', 'external']
  const legal: Array<{ status: ActivityStatus; blocker: BlockerKind }> = []
  for (const status of ACTIVITY_STATUSES) {
    for (const blocker of blockers) {
      if (isLegalStatusBlockerCombination(status, blocker)) legal.push({ status, blocker })
    }
  }
  assert.equal(legal.length, 13)
  assert.deepEqual(
    legal.map(entry => `${entry.status}:${entry.blocker ?? 'none'}`),
    [
      'backlog:none',
      'todo:none', 'todo:human', 'todo:external',
      'in_progress:none', 'in_progress:human', 'in_progress:external',
      'in_review:none', 'in_review:human', 'in_review:external',
      'done:none',
      'canceled:none',
      'duplicate:none',
    ],
  )
  assert.equal(isLegalStatusBlockerCombination('backlog', 'human'), false)
  assert.equal(isLegalStatusBlockerCombination('done', 'external'), false)
  assert.equal(isLegalStatusBlockerCombination('canceled', 'human'), false)
  assert.equal(isLegalStatusBlockerCombination('duplicate', 'external'), false)

  // Rule 1/3 execution constraints.
  assert.equal(isLegalActivityCombination('backlog', null, null), true)
  assert.equal(isLegalActivityCombination('backlog', null, executionDto('pending')), false)
  assert.equal(isLegalActivityCombination('todo', 'human', executionDto('active')), true)
  assert.equal(isLegalActivityCombination('done', null, null), true)
  assert.equal(isLegalActivityCombination('done', null, executionDto('done')), true)
  assert.equal(isLegalActivityCombination('done', null, executionDto('pending')), false)
  assert.equal(isLegalActivityCombination('done', null, executionDto('retired')), false)
  assert.equal(isLegalActivityCombination('done', null, executionDto('active')), false)
  assert.equal(isLegalActivityCombination('canceled', null, executionDto('active')), false)
  assert.equal(isLegalActivityCombination('canceled', null, executionDto('paused')), false)
  assert.equal(isLegalActivityCombination('canceled', null, executionDto('blocked')), false)
  assert.equal(isLegalActivityCombination('canceled', null, executionDto('retired')), true)
  assert.equal(isLegalActivityCombination('duplicate', null, executionDto('pending')), true)
  assert.equal(isLegalActivityCombination('in_review', null, executionDto('active')), true)
})

test('display id prefers issueId, numbering is atomic, and lazy registration is idempotent', async () => {
  const env = await createActivityEnv()
  try {
    await env.seedBot()
    env.clock.value = 2000
    const first = await env.registerRoot()
    assert.equal(first.created, true)
    assert.equal(first.activity.activityId.startsWith('act_'), true)
    assert.equal(first.activity.number, 1)
    assert.equal(first.activity.status, 'todo')
    assert.equal(first.activity.source, 'timeline')
    assert.equal(first.activity.rev, 1)
    assert.equal(first.activity.blocker, null)
    assert.equal(first.activity.ownerSessionId, 'session-home-bot_1')
    assert.equal(first.activity.treeId, 'tree-1')
    assert.equal(first.activity.rootTaskId, 'root-1')
    assert.equal(displayIdOf(first.activity), '#1')
    assert.deepEqual(await env.domain.table('counters').get('activity'), { name: 'activity', value: 1, updatedAt: 2000 })

    const duplicate = await env.activity.registerFromTimeline({
      ownerSessionId: 'session-home-bot_1',
      botId: 'bot_1',
      treeId: 'tree-1',
      rootTaskId: 'root-1',
      title: 'Ignored duplicate title',
    })
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.activity.activityId, first.activity.activityId)
    assert.equal([...env.domain.table('activity_sidecar').entries()].length, 1)
    assert.deepEqual(await env.domain.table('counters').get('activity'), { name: 'activity', value: 1, updatedAt: 2000 })

    env.clock.value = 3000
    const second = await env.registerRoot()
    assert.equal(second.activity.number, 2)
    assert.equal(displayIdOf(second.activity), '#2')

    // issueId wins over the local number once bound.
    const bound: ActivitySidecarRecord = { ...first.activity, issueId: 'ISS-42' }
    await env.domain.table('activity_sidecar').put(bound.activityId, bound as never)
    assert.equal(displayIdOf(bound), 'ISS-42')
    assert.equal(displayIdOf({ activityId: 'act_x', number: 9, issueId: undefined }), '#9')

    // Events are append-only and bounded.
    const detail = await env.activity.getActivityDetail(first.activity.activityId)
    assert.equal(detail.displayId, 'ISS-42')
    assert.equal(detail.description, 'Description 1')
    assert.equal(detail.execution, null)
    assert.equal(detail.recentEvents?.length, 1)
    assert.equal(detail.recentEvents?.[0]?.kind, 'activity/registered')
    assert.equal(detail.links?.length, 0)
    const registeredEvent = [...env.domain.table('activity_events').entries()][0]?.[1]
    assert.equal(registeredEvent?.mail, 'none')
    assert.equal(registeredEvent?.rev, 1)
    assert.deepEqual(registeredEvent?.actor, { kind: 'system' })

    assert.equal(truncateSummaryBytes('é'.repeat(4000), 100).length <= 50, true)
    assert.equal(Buffer.byteLength(truncateSummaryBytes('中'.repeat(4000), 4096), 'utf8') <= 4096, true)

    await expectRemoteError(env.activity.getActivityDetail('act_missing'), 'bots/not-found', { activityId: 'act_missing' })
  } finally {
    await env.dispose()
  }
})

test('transition guards, blocker writes, CAS conflicts, and settle completion gate', async () => {
  const executionMap = new Map<string, ActivityExecutionDto | null>()
  const env = await createActivityEnv({ execution: mapExecution(executionMap) })
  try {
    await env.seedBot()
    const { activity } = await env.registerRoot()
    const id = activity.activityId

    // activity_ask sets human blocker with askEventId + mail owed marker.
    const asked = await env.transition.ask({
      activityId: id,
      expectedRev: 1,
      question: 'Proceed with release?',
      options: ['A', 'B'],
      requestId: 'req-ask-1',
    })
    assert.equal(asked.status, 'todo')
    assert.equal(asked.rev, 2)
    assert.equal(asked.blocker?.kind, 'human')
    assert.equal(asked.blocker?.question, 'Proceed with release?')
    assert.deepEqual(asked.blocker?.options, ['A', 'B'])
    assert.equal(typeof asked.blocker?.askEventId, 'string')
    const askEventId = asked.blocker?.askEventId as string
    const eventsAfterAsk = [...env.domain.table('activity_events').entries()].map(([, event]) => event)
    const askEvent = eventsAfterAsk.find(event => event.eventId === askEventId)
    assert.equal(askEvent?.kind, 'activity/blocker-set')
    assert.equal(askEvent?.mail, 'owed')
    assert.equal(askEvent?.requestId, 'req-ask-1')
    assert.equal(askEvent?.rev, 2)
    assert.equal(askEvent?.baseRev, 1)

    // Stale expectedRev conflicts with current rev details.
    await expectRemoteError(
      env.transition.transition({ activityId: id, expectedRev: 1, status: 'in_progress' }),
      'bots/conflict',
      { rev: 2, entity: 'activity' },
    )

    // Clear blocker and move to in_progress in one guarded write.
    const inProgress = await env.transition.transition({
      activityId: id,
      expectedRev: 2,
      status: 'in_progress',
      blocker: null,
      requestId: 'req-progress',
    })
    assert.equal(inProgress.status, 'in_progress')
    assert.equal(inProgress.blocker, null)
    assert.equal(inProgress.rev, 3)
    // Same-millisecond events keep append order (transition then blocker-cleared).
    assert.deepEqual(inProgress.recentEvents?.slice(-2).map(event => event.kind), ['activity/transition', 'activity/blocker-cleared'])
    const transitionEvents = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .filter(event => event.requestId === 'req-progress')
    assert.deepEqual(transitionEvents.map(event => event.kind).sort(), ['activity/blocker-cleared', 'activity/transition'])
    assert.ok(transitionEvents.every(event => event.rev === 3 && event.baseRev === 2))

    // activity_wait sets external blocker without a wake mail marker.
    const waited = await env.transition.wait({
      activityId: id,
      expectedRev: 3,
      reason: 'CI is running',
      wakeRef: 'ci:check:42',
    })
    assert.equal(waited.status, 'in_progress')
    assert.equal(waited.blocker?.kind, 'external')
    assert.equal(waited.blocker?.reason, 'CI is running')
    assert.equal(waited.blocker?.wakeRef, 'ci:check:42')
    assert.equal(waited.rev, 4)
    const waitEvent = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .find(event => event.kind === 'activity/blocker-set' && event.summary === 'waiting: CI is running')
    assert.equal(waitEvent?.mail, 'none')

    // backlog requires blocker none and execution none.
    await expectRemoteError(
      env.transition.transition({ activityId: id, expectedRev: 4, status: 'backlog' }),
      'bots/locked',
      { reason: 'backlog-requires-no-blocker-or-execution' },
    )
    const backlog = await env.transition.transition({ activityId: id, expectedRev: 4, status: 'backlog', blocker: null })
    assert.equal(backlog.status, 'backlog')
    assert.equal(backlog.blocker, null)
    assert.equal(backlog.rev, 5)

    // Terminal statuses go through settle, not transition.
    await expectRemoteError(
      env.transition.transition({ activityId: id, expectedRev: 5, status: 'done' }),
      'bots/locked',
      { reason: 'terminal-requires-settle' },
    )

    // Active execution blocks done until idle/done; canceled also rejects active execution.
    executionMap.set(id, executionDto('active'))
    const todo = await env.transition.transition({ activityId: id, expectedRev: 5, status: 'in_progress' })
    assert.equal(todo.status, 'in_progress')
    assert.equal(todo.rev, 6)
    await expectRemoteError(
      env.transition.transition({ activityId: id, expectedRev: 6, status: 'backlog' }),
      'bots/locked',
      { reason: 'backlog-requires-no-blocker-or-execution' },
    )
    await expectRemoteError(
      env.transition.settle({ activityId: id, expectedRev: 6, outcome: 'canceled', evidence: 'dropped' }),
      'bots/locked',
      { reason: 'terminal-requires-idle-execution' },
    )
    await expectRemoteError(
      env.transition.settle({ activityId: id, expectedRev: 6, outcome: 'done', evidence: 'link' }),
      'bots/locked',
      { reason: 'done-requires-none-or-done-execution' },
    )
    executionMap.set(id, executionDto('done'))
    await expectRemoteError(
      env.transition.settle({ activityId: id, expectedRev: 6, outcome: 'done' }),
      'bots/locked',
      { reason: 'evidence-required' },
    )
    const settled = await env.transition.settle({
      activityId: id,
      expectedRev: 6,
      outcome: 'done',
      evidence: 'Deliverable doc linked',
      requestId: 'req-settle',
    })
    assert.equal(settled.status, 'done')
    assert.equal(settled.blocker, null)
    assert.equal(settled.rev, 7)
    assert.equal(typeof settled.recentEvents?.at(-1)?.summary, 'string')
    assert.match(settled.recentEvents?.at(-1)?.summary ?? '', /Deliverable doc linked/)
    const settleEvent = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .find(event => event.kind === 'activity/settled')
    assert.equal(settleEvent?.requestId, 'req-settle')
    assert.equal(settleEvent?.rev, 7)
    assert.equal(settleEvent?.baseRev, 6)

    // Terminal activities cannot ask or wait again.
    await expectRemoteError(
      env.transition.ask({ activityId: id, expectedRev: 7, question: 'Again?' }),
      'bots/locked',
      { reason: 'status-not-blockable' },
    )

    // Blocker cannot stay attached to a terminal status via transition.
    const other = await env.registerRoot()
    await expectRemoteError(
      env.transition.transition({ activityId: other.activity.activityId, expectedRev: 1, status: 'backlog', blocker: { kind: 'human', question: 'Hi' } }),
      'bots/locked',
    )
  } finally {
    await env.dispose()
  }
})

test('answerBlocker clears unbound human blocker idempotently and refuses bound or stale asks', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot()
    const { activity } = await env.registerRoot()
    const id = activity.activityId
    const asked = await env.transition.ask({
      activityId: id,
      expectedRev: 1,
      question: 'Pick one',
      options: ['A', 'B'],
    })
    const askEventId = asked.blocker?.askEventId as string
    assert.ok(askEventId)

    const request = {
      requestId: 'req-answer-1',
      activityId: id,
      expectedRev: 2,
      askEventId,
      answer: { kind: 'choice', value: 'A' },
    }
    const answered = await env.transition.answerBlocker(request)
    assert.equal(answered.blocker, null)
    assert.equal(answered.status, 'todo')
    assert.equal(answered.rev, 3)
    assert.equal(answered.displayId, '#1')
    const cleared = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .find(event => event.kind === 'activity/blocker-cleared')
    assert.deepEqual(cleared?.actor, { kind: 'owner' })
    assert.equal(cleared?.mail, 'owed')
    assert.equal(cleared?.requestId, 'req-answer-1')
    assert.equal(cleared?.rev, 3)
    const eventCount = [...env.domain.table('activity_events').entries()].length

    // Same request replays the first result without a second event.
    const replay = await env.transition.answerBlocker(request)
    assert.deepEqual(replay, answered)
    assert.equal([...env.domain.table('activity_events').entries()].length, eventCount)

    // Same requestId with different parameters conflicts.
    await expectRemoteError(
      env.transition.answerBlocker({ ...request, answer: { kind: 'text', value: 'changed' } }),
      'bots/conflict',
    )

    // Stale askEventId conflicts; invalid choices are rejected.
    const second = await env.transition.ask({
      activityId: id,
      expectedRev: 3,
      question: 'Pick one again',
      options: ['X', 'Y'],
    })
    const secondAskId = second.blocker?.askEventId as string
    await expectRemoteError(
      env.transition.answerBlocker({
        requestId: 'req-answer-2',
        activityId: id,
        expectedRev: 4,
        askEventId,
        answer: { kind: 'choice', value: 'X' },
      }),
      'bots/conflict',
    )
    await expectRemoteError(
      env.transition.answerBlocker({
        requestId: 'req-answer-3',
        activityId: id,
        expectedRev: 4,
        askEventId: secondAskId,
        answer: { kind: 'choice', value: 'Z' },
      }),
      'bots/invalid',
      { field: 'answer.value', reason: 'not-in-options' },
    )
    await expectRemoteError(
      env.transition.answerBlocker({
        requestId: 'req-answer-4',
        activityId: id,
        expectedRev: 3,
        askEventId: secondAskId,
        answer: { kind: 'text', value: 'ok' },
      }),
      'bots/conflict',
      { rev: 4, entity: 'activity' },
    )

    // Bound activities must be answered in Matter.
    const record = await env.activity.requireSidecar(id)
    await env.domain.table('activity_sidecar').put(id, { ...record, issueId: 'ISS-9' } as never)
    await expectRemoteError(
      env.transition.answerBlocker({
        requestId: 'req-answer-5',
        activityId: id,
        expectedRev: 4,
        askEventId: secondAskId,
        answer: { kind: 'text', value: 'ok' },
      }),
      'bots/blocker-in-matter',
      { activityId: id },
    )
  } finally {
    await env.dispose()
  }
})

test('links are unique by (activityId, kind, value), idempotent, and audited without sidecar rev bumps', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot()
    const { activity } = await env.registerRoot()
    const id = activity.activityId
    const first = await env.activity.link({
      activityId: id,
      kind: 'url',
      value: 'https://example.test/pr/1',
      label: 'PR 1',
      requestId: 'req-link-1',
    })
    assert.equal(first.created, true)
    assert.equal(first.link.kind, 'url')
    assert.equal(first.link.label, 'PR 1')
    assert.equal(first.link.createdBy, 'bot_1')
    const again = await env.activity.link({
      activityId: id,
      kind: 'url',
      value: 'https://example.test/pr/1',
      label: 'Different label ignored',
    })
    assert.equal(again.created, false)
    assert.equal(again.link.linkId, first.link.linkId)
    assert.equal(again.link.label, 'PR 1')
    assert.equal([...env.domain.table('activity_links').entries()].length, 1)

    const pr = await env.activity.link({ activityId: id, kind: 'pr', value: 'https://example.test/pr/1' })
    assert.equal(pr.created, true)
    assert.deepEqual((await env.activity.listLinks(id)).map(link => link.kind), ['url', 'pr'])
    const detail = await env.activity.getActivityDetail(id)
    assert.deepEqual(detail.linkKinds, ['pr', 'url'])
    assert.equal(detail.links?.length, 2)
    assert.deepEqual(detail.links?.map(link => link.kind), ['url', 'pr'])
    const record = await env.activity.requireSidecar(id)
    assert.equal(record.rev, 1)
    const events = [...env.domain.table('activity_events').entries()].map(([, event]) => event)
    assert.equal(events.filter(event => event.kind === 'activity/linked').length, 2)
    assert.ok(events.filter(event => event.kind === 'activity/linked').every(event => event.rev === 1))
    assert.equal(events.some(event => event.requestId === 'req-link-1'), true)

    const removed = await env.activity.unlink({ activityId: id, kind: 'url', value: 'https://example.test/pr/1' })
    assert.equal(removed.removed, true)
    const removedAgain = await env.activity.unlink({ activityId: id, kind: 'url', value: 'https://example.test/pr/1' })
    assert.equal(removedAgain.removed, false)
    assert.equal([...env.domain.table('activity_links').entries()].length, 1)
    assert.equal((await env.activity.requireSidecar(id)).rev, 1)

    await expectRemoteError(
      env.activity.link({ activityId: id, kind: 'bogus' as never, value: 'x' }),
      'bots/invalid',
      { field: 'kind', reason: 'invalid' },
    )
    await expectRemoteError(
      env.activity.link({ activityId: 'act_missing', kind: 'url', value: 'x' }),
      'bots/not-found',
    )
  } finally {
    await env.dispose()
  }
})

test('getBoard derives columns from status plus blocker, paginates, filters, and hides archived Bots', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const make = async (title: string) => {
      env.clock.value += 100
      const result = await env.registerRoot(undefined, { title, description: title })
      return result.activity
    }
    const planned = await make('Planned')
    const working = await make('Working')
    await env.transition.transition({ activityId: working.activityId, expectedRev: 1, status: 'in_progress' })
    const waiting = await make('Waiting')
    await env.transition.wait({ activityId: waiting.activityId, expectedRev: 1, reason: 'external' })
    const needsYou = await make('Needs you')
    await env.transition.transition({ activityId: needsYou.activityId, expectedRev: 1, status: 'in_progress' })
    await env.transition.ask({ activityId: needsYou.activityId, expectedRev: 2, question: 'Decide' })
    const review = await make('Review')
    await env.transition.transition({ activityId: review.activityId, expectedRev: 1, status: 'in_review' })
    const done = await make('Done')
    await env.transition.settle({ activityId: done.activityId, expectedRev: 1, outcome: 'done', evidence: 'shipped' })
    const archived = await make('Archived')
    await env.transition.settle({ activityId: archived.activityId, expectedRev: 1, outcome: 'duplicate', evidence: 'dup' })
    const otherBot = await env.registerRoot(undefined, { botId: 'bot_2', ownerSessionId: 'session-home-bot_2', title: 'Other bot' })

    assert.equal(boardColumnOf('backlog', null), 'planned')
    assert.equal(boardColumnOf('todo', { kind: 'human', since: 1 }), 'needs_you')
    assert.equal(boardColumnOf('in_review', { kind: 'external', since: 1 }), 'waiting')
    assert.equal(boardColumnOf('duplicate', null), 'archived')

    const board = await env.activity.getBoard()
    assert.deepEqual(board.columns.map(column => column.key), [
      'planned', 'in_progress', 'waiting', 'needs_you', 'in_review', 'done', 'archived',
    ])
    assert.equal(board.total, 8)
    const byKey = new Map(board.columns.map(column => [column.key, column]))
    assert.deepEqual(
      new Set(byKey.get('planned')?.activities.map(item => item.activityId)),
      new Set([planned.activityId, otherBot.activity.activityId]),
    )
    assert.equal(byKey.get('planned')?.status, 'todo')
    assert.equal(byKey.get('in_progress')?.activities[0]?.activityId, working.activityId)
    assert.equal(byKey.get('waiting')?.blocker, 'external')
    assert.equal(byKey.get('waiting')?.activities[0]?.blocker?.kind, 'external')
    assert.equal(byKey.get('needs_you')?.blocker, 'human')
    assert.equal(byKey.get('needs_you')?.activities[0]?.activityId, needsYou.activityId)
    assert.equal(byKey.get('in_review')?.activities[0]?.activityId, review.activityId)
    assert.equal(byKey.get('done')?.activities[0]?.activityId, done.activityId)
    assert.equal(byKey.get('archived')?.activities[0]?.activityId, archived.activityId)
    assert.equal(board.revision, env.domain.global.get().revision)

    const filtered = await env.activity.getBoard({ botId: 'bot_2' })
    assert.equal(filtered.botId, 'bot_2')
    assert.equal(filtered.total, 1)
    assert.equal(filtered.columns.find(column => column.key === 'planned')?.activities[0]?.activityId, otherBot.activity.activityId)

    // Archived Bots drop out of the default board.
    const bot2 = await env.domain.table('bots').get('bot_2')
    assert.ok(bot2)
    await env.domain.table('bots').put('bot_2', { ...bot2, archivedAt: 9999 } as never)
    const withoutArchivedBot = await env.activity.getBoard()
    assert.equal(withoutArchivedBot.total, 7)

    // Paginate with opaque cursors until exhausted.
    const seen: string[] = []
    let cursor: string | undefined
    let pageCount = 0
    do {
      const page = await env.activity.getBoard({ ...(cursor === undefined ? {} : { cursor }), limit: 3 })
      pageCount += 1
      for (const column of page.columns) {
        for (const item of column.activities) seen.push(item.activityId)
      }
      cursor = page.nextCursor
    } while (cursor !== undefined)
    assert.equal(pageCount, 3)
    assert.equal(seen.length, 7)
    assert.equal(new Set(seen).size, 7)

    await expectRemoteError(env.activity.getBoard({ limit: 0 }), 'bots/invalid', { field: 'limit', reason: 'invalid' })
    await expectRemoteError(env.activity.getBoard({ cursor: 'bad cursor' }), 'bots/invalid', { field: 'cursor', reason: 'malformed' })
    await expectRemoteError(
      env.activity.getBoard({ extra: 1 } as never),
      'bots/invalid',
      { field: 'options.extra', reason: 'unknown-field' },
    )
  } finally {
    await env.dispose()
  }
})

test('getActivity returns tail summaries and execution while sidecar rev tracks max event rev', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot()
    const { activity } = await env.registerRoot()
    const id = activity.activityId
    await env.activity.link({ activityId: id, kind: 'file', value: 'docs/report.md' })
    let rev = 1
    for (let index = 0; index < 12; index += 1) {
      env.clock.value += 10
      // Alternate ask and clear to append one event plus sidecar rev each time.
      await env.transition.ask({ activityId: id, expectedRev: rev, question: `Question ${index}` })
      rev += 1
      await env.transition.transition({ activityId: id, expectedRev: rev, blocker: null })
      rev += 1
    }
    const detail = await env.activity.getActivityDetail(id)
    assert.equal(detail.rev, rev)
    assert.equal(detail.recentEvents?.length, 20)
    assert.equal(detail.links?.length, 1)
    assert.equal(detail.description, 'Description 1')
    assert.equal(detail.workerRuns, undefined)
    for (const event of detail.recentEvents ?? []) {
      assert.deepEqual(Object.keys(event).sort(), ['at', 'eventId', 'kind', 'summary'])
      assert.equal(Buffer.byteLength(event.summary ?? '', 'utf8') <= 4096, true)
    }
    // Verify sidecar.rev === max(event.rev) for this activity.
    const events = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .filter(event => event.activityId === id && typeof event.rev === 'number')
    const maxEventRev = Math.max(...events.map(event => event.rev as number))
    assert.equal(maxEventRev, rev)
    assert.equal((await env.activity.requireSidecar(id)).rev, rev)
  } finally {
    await env.dispose()
  }
})

test('lazy timeline registration is driven by the timeline projection and execution stays read-only', async () => {
  const timeline = { view: { trees: [] as unknown[] } }
  const env = await createActivityEnv({ timeline })
  try {
    await env.seedBot()
    const registrar = new ActivityRegistrar(env.ctx, {
      activity: env.activity,
      viewOfSession: session => env.execution instanceof TimelineExecutionReader ? env.execution.timelineViewOf(session) : undefined,
      viewForSessionId: sessionId => env.execution instanceof TimelineExecutionReader ? env.execution.viewForSession(sessionId) : undefined,
    })
    await registrar.whenSettled()
    assert.equal([...env.domain.table('activity_sidecar').entries()].length, 0)

    const view = {
      trees: [{
        id: 'tree-1',
        title: 'Ship S2 plan',
        tasks: [
          { id: 'root-1', parent: null, title: 'Ship S2', description: 'Deliver S2', status: 'active', done: [0, 2], timeShare: 1, mode: 'serial' },
          { id: 'child-a', parent: 'root-1', title: 'Code', description: '', status: 'done', done: [1, 1], timeShare: 1, mode: 'serial' },
          { id: 'child-b', parent: 'root-1', title: 'Test', description: '', status: 'active', done: [0, 1], timeShare: 1, mode: 'serial' },
        ],
      }],
    }
    env.emitTimelineChange('session-home-bot_1', view)
    await registrar.whenSettled()
    const sidecars = [...env.domain.table('activity_sidecar').entries()].map(([, row]) => row)
    assert.equal(sidecars.length, 1)
    const record = sidecars[0] as unknown as ActivitySidecarRecord
    assert.equal(record.source, 'timeline')
    assert.equal(record.status, 'todo')
    assert.equal(record.number, 1)
    assert.equal(record.title, 'Ship S2')
    assert.equal(record.description, 'Deliver S2')
    assert.equal(record.treeId, 'tree-1')
    assert.equal(record.rootTaskId, 'root-1')

    const activeDetail = await env.activity.getActivityDetail(record.activityId)
    assert.equal(activeDetail.execution?.kind, 'plan')
    assert.equal(activeDetail.execution?.sessionId, 'session-home-bot_1')
    assert.equal(activeDetail.execution?.treeId, 'tree-1')
    assert.equal(activeDetail.execution?.rootTaskId, 'root-1')
    assert.equal(activeDetail.execution?.rollup, 'active')
    assert.equal(activeDetail.execution?.progress, 0.5)
    assert.deepEqual(activeDetail.execution?.counts, { total: 3, pending: 0, active: 2, paused: 0, blocked: 0, done: 1, retired: 0 })

    // Timeline change updates only the derived execution; sidecar rev/status stay unchanged.
    const beforeRev = (await env.activity.requireSidecar(record.activityId)).rev
    const doneView = {
      trees: [{
        id: 'tree-1',
        title: 'Ship S2 plan',
        tasks: [
          { id: 'root-1', parent: null, title: 'Ship S2', description: 'Deliver S2', status: 'active', done: [0, 2], timeShare: 1 },
          { id: 'child-a', parent: 'root-1', title: 'Code', status: 'done', done: [1, 1], timeShare: 1 },
          { id: 'child-b', parent: 'root-1', title: 'Test', status: 'done', done: [1, 1], timeShare: 1 },
        ],
      }],
    }
    env.emitTimelineChange('session-home-bot_1', doneView)
    await registrar.whenSettled()
    const doneDetail = await env.activity.getActivityDetail(record.activityId)
    assert.equal(doneDetail.execution?.rollup, 'done')
    assert.equal(doneDetail.execution?.progress, 1)
    assert.equal(doneDetail.status, 'todo')
    assert.equal(doneDetail.rev, beforeRev)
    assert.equal((await env.activity.requireSidecar(record.activityId)).status, 'todo')

    // Duplicate timeline event is idempotent; a second root registers with next number.
    env.emitTimelineChange('session-home-bot_1', doneView)
    await registrar.whenSettled()
    assert.equal([...env.domain.table('activity_sidecar').entries()].length, 1)
    const twoRoots = {
      trees: [{
        id: 'tree-1',
        title: 'Ship S2 plan',
        tasks: [
          ...doneView.trees[0]!.tasks,
          { id: 'root-2', parent: null, title: 'Follow-up', description: '', status: 'pending', done: [0, 1], timeShare: 1 },
        ],
      }],
    }
    env.emitTimelineChange('session-home-bot_1', twoRoots)
    await registrar.whenSettled()
    const all = [...env.domain.table('activity_sidecar').entries()].map(([, row]) => row as unknown as ActivitySidecarRecord)
    assert.equal(all.length, 2)
    assert.deepEqual(all.map(item => item.number).sort(), [1, 2])

    // Other sessions are ignored.
    env.emitTimelineChange('not-a-home-session', twoRoots)
    await registrar.whenSettled()
    assert.equal([...env.domain.table('activity_sidecar').entries()].length, 2)

    // extractTimelineRoots only takes parent === null tasks.
    const roots = extractTimelineRoots(twoRoots)
    assert.deepEqual(roots.map(root => root.rootTaskId), ['root-1', 'root-2'])
    registrar.dispose()
  } finally {
    await env.dispose()
  }
})

test('deriveExecution mirrors Timeline rollup/progress/counts for pending, blocked, paused, retired and missing tasks', () => {
  const view = (tasks: unknown[]) => ({ trees: [{ id: 't1', title: 'Tree', tasks }] })
  const pending = deriveExecution(view([
    { id: 'r', parent: null, title: 'Root', status: 'pending', done: [0, 1], timeShare: 1 },
  ]), 's1', 't1', 'r')
  assert.equal(pending?.rollup, 'pending')
  assert.equal(pending?.progress, 0)
  assert.deepEqual(pending?.counts, { total: 1, pending: 1, active: 0, paused: 0, blocked: 0, done: 0, retired: 0 })

  const blocked = deriveExecution(view([
    { id: 'r', parent: null, title: 'Root', status: 'active', done: [0, 3], timeShare: 1 },
    { id: 'a', parent: 'r', title: 'A', status: 'done', done: [1, 1], timeShare: 1 },
    { id: 'b', parent: 'r', title: 'B', status: 'blocked', done: [0, 1], timeShare: 1 },
    { id: 'c', parent: 'r', title: 'C', status: 'paused', done: [0, 1], timeShare: 1 },
  ]), 's1', 't1', 'r')
  assert.equal(blocked?.rollup, 'blocked')
  assert.equal(blocked?.progress, 0.3333)

  const paused = deriveExecution(view([
    { id: 'r', parent: null, title: 'Root', status: 'active', done: [0, 2], timeShare: 1 },
    { id: 'a', parent: 'r', title: 'A', status: 'paused', done: [0, 1], timeShare: 1 },
    { id: 'b', parent: 'r', title: 'B', status: 'paused', done: [0, 1], timeShare: 1 },
  ]), 's1', 't1', 'r')
  assert.equal(paused?.rollup, 'paused')

  const retired = deriveExecution(view([
    { id: 'r', parent: null, title: 'Root', status: 'retired', done: [0, 1], timeShare: 1 },
  ]), 's1', 't1', 'r')
  assert.equal(retired?.rollup, 'retired')
  assert.equal(retired?.progress, 0)

  assert.equal(deriveExecution(view([]), 's1', 't1', 'r'), null)
  assert.equal(deriveExecution(view([{ id: 'r', parent: null, title: 'Root', status: 'pending', done: [0, 1] }]), 's1', 'missing', 'r'), null)
  assert.equal(deriveExecution(undefined, 's1', 't1', 'r'), null)
})

test('Bot snapshot counts reflect real Activity blocker and status columns', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot()
    const one = await env.registerRoot()
    await env.transition.ask({ activityId: one.activity.activityId, expectedRev: 1, question: 'Need owner' })
    const two = await env.registerRoot()
    await env.transition.wait({ activityId: two.activity.activityId, expectedRev: 1, reason: 'Wait CI' })
    const three = await env.registerRoot()
    await env.transition.transition({ activityId: three.activity.activityId, expectedRev: 1, status: 'in_progress' })
    const four = await env.registerRoot()
    await env.transition.settle({ activityId: four.activity.activityId, expectedRev: 1, outcome: 'done', evidence: 'done' })

    const registry = new BotRegistry(env.ctx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: Config({ botsRoot: env.botsRoot } as BotsConfig) as BotsConfig,
      activity: env.activity,
      mutationQueue: new SerialQueue(),
    })
    const snapshot = await registry.getSnapshot()
    assert.equal(snapshot.bots.length, 1)
    assert.deepEqual(snapshot.bots[0]?.counts, {
      needsYou: 1,
      waiting: 1,
      inProgress: 1,
      total: 4,
      runningWorkers: 0,
    })
  } finally {
    await env.dispose()
  }
})

test('sidecars, events, links, and counters recover across domain restart', async () => {
  const harness = await createStorageHarness()
  const clock = { value: 1000 }
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    const ctx = new Context()
    const config = Config({} as BotsConfig) as BotsConfig
    const execution = mapExecution(new Map())
    const first = new BotActivity(ctx, { ready: Promise.resolve(domain), now: () => clock.value, config, execution })
    await first.ensureInitialized()
    await domain.table('bots').put('bot_1', {
      id: 'bot_1', hostId: 'local', name: 'Bot', folder: 'bot_1', homeDir: '/tmp/bot_1',
      agentPreset: 'matter', homeSessionState: 'ready', homeSessionId: 'session-home-bot_1',
      whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    const registered = await first.registerFromTimeline({
      ownerSessionId: 'session-home-bot_1', botId: 'bot_1', treeId: 'tree-1', rootTaskId: 'root-1',
      title: 'Recover me', description: 'Restart check',
    })
    const id = registered.activity.activityId
    const transition = new BotTransition(first, execution)
    await transition.transition({ activityId: id, expectedRev: 1, status: 'in_progress', requestId: 'req-restart' })
    await first.link({ activityId: id, kind: 'pr', value: 'https://example.test/pr/9', createdBy: 'bot_1' })
    await domain.close()

    const reopened = await harness.facility.open(dshBotsDomain)
    const second = new BotActivity(new Context(), { ready: Promise.resolve(reopened), now: () => clock.value, config, execution })
    await second.ensureInitialized()
    const detail = await second.getActivityDetail(id)
    assert.equal(detail.displayId, '#1')
    assert.equal(detail.status, 'in_progress')
    assert.equal(detail.rev, 2)
    assert.equal(detail.description, 'Restart check')
    assert.equal(detail.links?.[0]?.kind, 'pr')
    assert.deepEqual(detail.linkKinds, ['pr'])
    assert.ok((detail.recentEvents ?? []).length >= 3)

    // Counter continues monotonically after restart.
    const next = await second.registerFromTimeline({
      ownerSessionId: 'session-home-bot_1', botId: 'bot_1', treeId: 'tree-1', rootTaskId: 'root-2',
      title: 'Next',
    })
    assert.equal(next.activity.number, 2)
    await reopened.close()
  } finally {
    await harness.dispose()
  }
})

test('reconciliation appends activity/reconciled on open when sidecar rev and event max disagree', async () => {
  const harness = await createStorageHarness()
  try {
    const clock = { value: 5000 }
    const config = Config({} as BotsConfig) as BotsConfig
    const execution = mapExecution(new Map())
    const domain = await harness.facility.open(dshBotsDomain)
    const first = new BotActivity(new Context(), { ready: Promise.resolve(domain), now: () => clock.value, config, execution })
    await first.ensureInitialized()
    await domain.table('bots').put('bot_1', {
      id: 'bot_1', hostId: 'local', name: 'Bot', folder: 'bot_1', homeDir: '/tmp/bot_1',
      agentPreset: 'matter', homeSessionState: 'ready', homeSessionId: 'session-home-bot_1',
      whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    const high = await first.registerFromTimeline({
      ownerSessionId: 'session-home-bot_1', botId: 'bot_1', treeId: 'tree-1', rootTaskId: 'root-high', title: 'High',
    })
    const low = await first.registerFromTimeline({
      ownerSessionId: 'session-home-bot_1', botId: 'bot_1', treeId: 'tree-1', rootTaskId: 'root-low', title: 'Low',
    })

    // Sidecar ahead of its events (crash between sidecar put and event append).
    const highRecord = await first.requireSidecar(high.activity.activityId)
    await domain.table('activity_sidecar').put(high.activity.activityId, { ...highRecord, rev: 5 } as never)
    // Events ahead of sidecar.
    const lowRecord = await first.requireSidecar(low.activity.activityId)
    await domain.table('activity_events').put('evt_ahead', {
      eventId: 'evt_ahead', activityId: low.activity.activityId, botId: 'bot_1', at: 6000,
      kind: 'activity/note', actor: { kind: 'system' }, summary: 'ahead', mail: 'none', rev: 4,
    } as never)
    assert.equal(lowRecord.rev, 1)
    await domain.close()

    const reopened = await harness.facility.open(dshBotsDomain)
    const second = new BotActivity(new Context(), { ready: Promise.resolve(reopened), now: () => clock.value, config, execution })
    await second.ensureInitialized()
    const events = [...reopened.table('activity_events').entries()].map(([, event]) => event)
    const highReconciled = events.filter(event => event.activityId === high.activity.activityId && event.kind === 'activity/reconciled')
    const lowReconciled = events.filter(event => event.activityId === low.activity.activityId && event.kind === 'activity/reconciled')
    assert.equal(highReconciled.length, 1)
    assert.equal(highReconciled[0]?.rev, 5)
    assert.equal(highReconciled[0]?.baseRev, 5)
    assert.equal((await second.requireSidecar(high.activity.activityId)).rev, 5)
    assert.equal(lowReconciled.length, 1)
    assert.equal(lowReconciled[0]?.rev, 4)
    assert.equal(lowReconciled[0]?.baseRev, 1)
    assert.equal((await second.requireSidecar(low.activity.activityId)).rev, 4)
    for (const activityId of [high.activity.activityId, low.activity.activityId]) {
      const maxEventRev = Math.max(...events.filter(event => event.activityId === activityId && typeof event.rev === 'number').map(event => event.rev as number))
      assert.equal(maxEventRev, (await second.requireSidecar(activityId)).rev)
    }
    await reopened.close()

    // Re-opening after consistent state does not append another reconciled event.
    const again = await harness.facility.open(dshBotsDomain)
    const third = new BotActivity(new Context(), { ready: Promise.resolve(again), now: () => clock.value, config, execution })
    await third.ensureInitialized()
    const reconciledCount = [...again.table('activity_events').entries()]
      .filter(([, event]) => event.kind === 'activity/reconciled')
      .length
    assert.equal(reconciledCount, 2)
    await again.close()
  } finally {
    await harness.dispose()
  }
})
