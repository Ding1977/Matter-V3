import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { createActivityEnv, mapExecution } from './activity-support.ts'

const OPTIONAL_ABSENT = { isAvailable: () => false } as const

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
    if (details !== undefined) assert.deepEqual((error as { details?: unknown }).details, details)
  }
}

test('dshBots board/detail/answerBlocker serve real Activity state with owner-only access', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot()
    const { activity } = await env.registerRoot()
    const id = activity.activityId
    const asked = await env.transition.ask({
      activityId: id,
      expectedRev: 1,
      question: 'Ship it?',
      options: ['yes', 'no'],
    })
    const askEventId = asked.blocker?.askEventId as string
    assert.ok(askEventId)

    const ctx = new Context()
    const service = new BotAdminService(ctx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: Config({ botsRoot: env.botsRoot } as BotsConfig) as BotsConfig,
      optionalServices: OPTIONAL_ABSENT,
      activity: env.activity,
      transition: env.transition,
      execution: env.execution,
      mutationQueue: env.queue,
    })

    const snapshot = await service.getBotsSnapshot()
    assert.equal(snapshot.bots.length, 1)
    assert.equal(snapshot.bots[0]?.counts?.needsYou, 1)
    assert.equal(snapshot.bots[0]?.counts?.total, 1)

    const board = await service.getBoard({ botId: 'bot_1' })
    assert.equal(board.total, 1)
    assert.equal(board.columns.find(column => column.key === 'needs_you')?.activities[0]?.activityId, id)

    const detail = await service.getActivity(id)
    assert.equal(detail.displayId, '#1')
    assert.equal(detail.status, 'todo')
    assert.equal(detail.blocker?.kind, 'human')
    assert.equal(detail.recentEvents?.at(-1)?.kind, 'activity/blocker-set')

    await expectRemoteError(service.getActivity(''), 'bots/invalid', { field: 'activityId', reason: 'invalid' })
    await expectRemoteError(service.getActivity('act_missing'), 'bots/not-found', { activityId: 'act_missing' })

    const request = {
      requestId: 'remote-answer-1',
      activityId: id,
      expectedRev: 2,
      askEventId,
      answer: { kind: 'choice' as const, value: 'yes' },
    }
    await expectRemoteError(service.answerBlocker({ ...request, requestId: 'remote-answer-bad', expectedRev: 1 }), 'bots/conflict', {
      rev: 2,
      entity: 'activity',
    })
    await expectRemoteError(service.answerBlocker({ ...request, extra: true } as never), 'bots/invalid', {
      field: 'extra',
      reason: 'unknown-field',
    })
    const answered = await service.answerBlocker(request)
    assert.equal(answered.blocker, null)
    assert.equal(answered.status, 'todo')
    assert.equal(answered.rev, 3)
    assert.equal(answered.displayId, '#1')

    const movedBoard = await service.getBoard()
    assert.equal(movedBoard.columns.find(column => column.key === 'needs_you')?.activities.length, 0)
    assert.equal(movedBoard.columns.find(column => column.key === 'planned')?.activities[0]?.activityId, id)

    // Bound activity rejects answerBlocker with bots/blocker-in-matter before rev checks.
    await env.transition.ask({ activityId: id, expectedRev: 3, question: 'Bound question' })
    const boundRecord = await env.activity.requireSidecar(id)
    await env.domain.table('activity_sidecar').put(id, { ...boundRecord, issueId: 'ISS-3' } as never)
    await expectRemoteError(
      service.answerBlocker({
        requestId: 'remote-answer-bound',
        activityId: id,
        expectedRev: 4,
        askEventId: (await env.activity.requireSidecar(id)).blocker?.askEventId as string,
        answer: { kind: 'text', value: 'yes' },
      }),
      'bots/blocker-in-matter',
      { activityId: id },
    )

    // Non-owner peer is refused before touching storage.
    const invocation = {
      request: { namespace: 'dshBots', method: 'answerBlocker', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    } as unknown as RemoteInvocation
    const nonOwner = new BotAdminService(new Context().extend({ invocation }), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: Config({ botsRoot: env.botsRoot } as BotsConfig) as BotsConfig,
      optionalServices: OPTIONAL_ABSENT,
      activity: env.activity,
      transition: env.transition,
      execution: env.execution,
      mutationQueue: env.queue,
    })
    await expectRemoteError(nonOwner.answerBlocker({
      requestId: 'non-owner',
      activityId: id,
      expectedRev: 4,
      askEventId: 'evt_x',
      answer: { kind: 'text', value: 'x' },
    }), 'bots/forbidden', { reason: 'not-owner' })
    await expectRemoteError(nonOwner.getBoard(), 'bots/forbidden', { reason: 'not-owner' })
    await expectRemoteError(nonOwner.getActivity(id), 'bots/forbidden', { reason: 'not-owner' })
  } finally {
    await env.dispose()
  }
})
