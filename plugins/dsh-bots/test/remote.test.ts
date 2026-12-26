import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { dshBotsDomain } from '../src/host/domain.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { createStorageHarness } from './support.ts'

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

function deps(ready: Promise<never> | ReturnType<typeof Promise.resolve>, now = 1_234): ConstructorParameters<typeof BotAdminService>[1] {
  return {
    ready: ready as ConstructorParameters<typeof BotAdminService>[1]['ready'],
    now: () => now,
    config: Config({} as BotsConfig) as BotsConfig,
    optionalServices: OPTIONAL_ABSENT,
  }
}

test('dshBots S0 read methods serve empty models from the opened domain', async () => {
  const harness = await createStorageHarness()
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    await domain.global.set({ revision: 7, matterEventsCursor: 0, lastCleanupAt: 0 })
    const ctx = new Context()
    const service = new BotAdminService(ctx, {
      ready: Promise.resolve(domain),
      now: () => 1_234,
      config: Config({} as BotsConfig) as BotsConfig,
      optionalServices: OPTIONAL_ABSENT,
    })
    assert.ok(ctx.get('dshBots'))

    assert.deepEqual(await service.getBotsSnapshot(), { revision: 7, generatedAt: 1_234, bots: [] })
    const board = await service.getBoard()
    assert.equal(board.revision, 7)
    assert.equal(board.generatedAt, 1_234)
    assert.equal(board.total, 0)
    assert.deepEqual(board.columns.map(column => column.key), [
      'planned', 'in_progress', 'waiting', 'needs_you', 'in_review', 'done', 'archived',
    ])
    assert.ok(board.columns.every(column => column.activities.length === 0))
    const filtered = await service.getBoard({ botId: 'bot_1', limit: 10 })
    assert.equal(filtered.revision, 7)
    assert.equal(filtered.botId, 'bot_1')
    assert.equal(filtered.total, 0)
    assert.equal(filtered.columns.length, 7)
    assert.deepEqual(await service.listWorkerRuns(), [])
    assert.deepEqual(await service.listWorkerRuns({ botId: 'bot_1' }), [])
    await expectRemoteError(service.getBot('bot_missing'), 'bots/not-found', { botId: 'bot_missing' })
    await expectRemoteError(service.getActivity('act_missing'), 'bots/not-found', { activityId: 'act_missing' })
    assert.equal(service.hasOptionalService('schedule'), false)
    await domain.close()
  } finally {
    await harness.dispose()
  }
})

test('non-owner principals are refused with bots/forbidden', async () => {
  const invocation = {
    request: { namespace: 'dshBots', method: 'getBotsSnapshot', args: {} },
    service: 'dshBots',
    peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
    signal: new AbortController().signal,
  } as unknown as RemoteInvocation
  const ctx = new Context().extend({ invocation })
  const service = new BotAdminService(ctx, deps(Promise.resolve(null) as never))
  await expectRemoteError(service.getBotsSnapshot(), 'bots/forbidden', { reason: 'not-owner' })
  await expectRemoteError(service.getBot('bot_1'), 'bots/forbidden', { reason: 'not-owner' })
  await expectRemoteError(service.getBoard(), 'bots/forbidden', { reason: 'not-owner' })
  await expectRemoteError(service.getActivity('act_1'), 'bots/forbidden', { reason: 'not-owner' })
  await expectRemoteError(service.answerBlocker({
    requestId: 'req_1', activityId: 'act_1', expectedRev: 1, askEventId: 'evt_1',
    answer: { kind: 'text', value: 'ok' },
  }), 'bots/forbidden', { reason: 'not-owner' })
  await expectRemoteError(service.listWorkerRuns(), 'bots/forbidden', { reason: 'not-owner' })
})

test('domain readiness failures surface as bots/not-ready', async () => {
  const ctx = new Context()
  const service = new BotAdminService(ctx, deps(Promise.reject(new Error('open failed')) as never))
  await expectRemoteError(service.getBotsSnapshot(), 'bots/not-ready', { service: 'storageDomain' })
  await expectRemoteError(service.getBot('bot_1'), 'bots/not-ready', { service: 'storageDomain' })
  await expectRemoteError(service.getBoard(), 'bots/not-ready', { service: 'storageDomain' })
})
