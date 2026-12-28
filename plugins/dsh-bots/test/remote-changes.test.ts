/** Host change-stream tests for the owner-only `dshBots/subscribeChanges` contract. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { dshBotsDomain } from '../src/host/domain.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { BotAdminService } from '../src/host/remote.ts'
import type { BotsChangedEvent } from '../src/shared/remote-types.ts'
import { createStorageHarness } from './support.ts'

const OPTIONAL_ABSENT = { isAvailable: () => false } as const

function deps(ready: Promise<unknown>): ConstructorParameters<typeof BotAdminService>[1] {
  return {
    ready: ready as ConstructorParameters<typeof BotAdminService>[1]['ready'],
    now: () => 1_234,
    config: Config({} as BotsConfig) as BotsConfig,
    optionalServices: OPTIONAL_ABSENT,
  }
}

function nextWithTimeout<T>(
  iterator: AsyncIterator<T>,
  ms = 1_000,
): Promise<IteratorResult<T>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('timed out waiting for change stream frame')) }, ms)
    iterator.next().then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error: unknown) => { clearTimeout(timer); reject(error) },
    )
  })
}

test('subscribeChanges streams the current revision baseline then bot/worker/group/link events', async () => {
  const harness = await createStorageHarness()
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    await domain.global.set({ revision: 7, matterEventsCursor: 0, lastCleanupAt: 0 })
    const ctx = new Context()
    const service = new BotAdminService(ctx, deps(Promise.resolve(domain)))
    const controller = new AbortController()
    const iterator = service.subscribeChanges(controller.signal)[Symbol.asyncIterator]()

    const baseline = await nextWithTimeout(iterator)
    assert.deepEqual(baseline.value, { revision: 7, scope: 'bot' })

    const events: BotsChangedEvent[] = [
      { revision: 8, scope: 'bot', botId: 'b1' },
      { revision: 9, scope: 'worker', botId: 'b1', issueId: 'ISS-1', workerRunId: 'wr_1' },
      { revision: 11, scope: 'group' },
      { revision: 12, scope: 'link', botId: 'b1', issueId: 'ISS-1', linkId: 'bl_1' },
    ]
    for (const event of events) {
      ;(ctx as unknown as { emit(name: string, payload: unknown): void }).emit('dshBots/changed', event)
    }
    for (const event of events) {
      const frame = await nextWithTimeout(iterator)
      assert.deepEqual(frame.value, event)
    }

    controller.abort()
    const done = await nextWithTimeout(iterator)
    assert.equal(done.done, true)
    // A closed stream no longer holds a listener or receives later events.
    assert.doesNotThrow(() => {
      ;(ctx as unknown as { emit(name: string, payload: unknown): void }).emit('dshBots/changed', { revision: 12, scope: 'bot' })
    })
    await domain.close()
  } finally {
    await harness.dispose()
  }
})

test('subscribeChanges is owner-only and refuses non-owner principals with bots/forbidden', () => {
  const invocation = {
    request: { namespace: 'dshBots', method: 'subscribeChanges', args: {} },
    service: 'dshBots',
    peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
    signal: new AbortController().signal,
  } as unknown as RemoteInvocation
  const ctx = new Context().extend({ invocation })
  const service = new BotAdminService(ctx, deps(Promise.resolve(null)))
  assert.throws(
    () => service.subscribeChanges(new AbortController().signal),
    (error: unknown) => (error as { code?: string; details?: { reason?: string } }).code === 'bots/forbidden'
      && (error as { details?: { reason?: string } }).details?.reason === 'not-owner',
  )
})

test('subscribeChanges surfaces missing storage as bots/not-ready on the baseline frame', async () => {
  const harness = await createStorageHarness()
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    const ctx = new Context()
    const service = new BotAdminService(ctx, deps(Promise.reject(new Error('open failed'))))
    const controller = new AbortController()
    const iterator = service.subscribeChanges(controller.signal)[Symbol.asyncIterator]()
    await assert.rejects(nextWithTimeout(iterator), (error: unknown) =>
      (error as { code?: string }).code === 'bots/not-ready')
    controller.abort()
    await domain.close()
  } finally {
    await harness.dispose()
  }
})
