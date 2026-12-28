import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as BotsPlugin from '../src/host/index.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import {
  BOTS_USAGE_PROJECTION_KEY,
  BOTS_USAGE_STATE_VERSION,
  DshBotsUsageCollector,
  applyDshBotsUsage,
  createDshBotsUsageProjection,
  dshBotsUsageStateSchema,
  type DshBotsUsageState,
  type UsageProjectionHandle,
} from '../src/host/usage.ts'
import { BotsStore } from '../src/host/store.ts'
import { dshBotsDomain } from '../src/host/domain.ts'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, settle } from './support.ts'

test('dsh-bots-usage fold returns the same state reference for unrelated events and folds turns, tools, tokens, and last text', () => {
  const definition = createDshBotsUsageProjection()
  assert.equal(definition.key, BOTS_USAGE_PROJECTION_KEY)
  assert.equal(BOTS_USAGE_PROJECTION_KEY, 'dsh-bots-usage')
  assert.equal(definition.stateVersion, BOTS_USAGE_STATE_VERSION)
  assert.equal(definition.stateVersion, 1)
  assert.equal('wire' in definition, false)
  const initial = definition.init()
  assert.deepEqual(initial, {
    turns: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
  })
  assert.deepEqual(dshBotsUsageStateSchema.parse(initial), initial)

  for (const unrelated of [
    { type: 'user/message', data: { message: { content: [{ type: 'text', text: 'hi' }] } } },
    { type: 'tool/call', data: { name: 'x' } },
    { type: 'step/start', data: {} },
    { type: 'turn/start', data: {} },
    { type: 'plugin:other/thing', data: {} },
    null,
    {},
  ]) {
    assert.equal(applyDshBotsUsage(initial, unrelated), initial)
  }

  const first = applyDshBotsUsage(initial, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'hidden' },
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'world' },
        ],
      },
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 4 },
    },
  })
  assert.equal(first.inputTokens, 100)
  assert.equal(first.outputTokens, 20)
  assert.equal(first.cacheRead, 30)
  assert.equal(first.cacheWrite, 4)
  assert.equal(first.lastAssistantText, 'Hello world')
  assert.equal(first.turns, 0)
  assert.equal(first.toolCalls, 0)
  assert.deepEqual(dshBotsUsageStateSchema.parse(first), first)

  const withTool = applyDshBotsUsage(first, { type: 'tool/result', data: { turn: 1, step: 1 } })
  assert.equal(withTool.toolCalls, 1)
  assert.equal(withTool.inputTokens, 100)
  const withTurn = applyDshBotsUsage(withTool, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(withTurn.turns, 1)
  assert.equal(withTurn.toolCalls, 1)
  assert.equal(withTurn.lastAssistantText, 'Hello world')

  // Text-only assistant message keeps tokens and updates text.
  const textOnly = applyDshBotsUsage(withTurn, {
    type: 'assistant/message',
    data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'Second' }] } },
  })
  assert.equal(textOnly.inputTokens, 100)
  assert.equal(textOnly.lastAssistantText, 'Second')
  // Usage-only message keeps previous text.
  const usageOnly = applyDshBotsUsage(textOnly, {
    type: 'assistant/message',
    data: {
      turn: 2,
      step: 2,
      message: { role: 'assistant', content: [] },
      usage: { inputTokens: 5, outputTokens: 6 },
    },
  })
  assert.equal(usageOnly.inputTokens, 105)
  assert.equal(usageOnly.outputTokens, 26)
  assert.equal(usageOnly.lastAssistantText, 'Second')
  // Neither usage nor text returns the exact same reference.
  assert.equal(applyDshBotsUsage(usageOnly, { type: 'assistant/message', data: { message: { content: [] } } }), usageOnly)
})

test('usage collector caches previews on durable turn/end and tool/result triggers without writing a usage ledger', async () => {
  const harness = await createStorageHarness()
  const ctx = new Context()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-usage-'))
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    const config = Config({ botsRoot } as BotsConfig) as BotsConfig
    const store = new BotsStore(ctx, { ready: Promise.resolve(domain), now: () => 9000, config })
    await store.ensureInitialized()
    await domain.table('bots').put('bot_1', {
      id: 'bot_1', hostId: 'local', name: 'Bot bot_1', folder: 'bot_1', homeDir: join(botsRoot, 'bot_1'),
      agentPreset: 'matter-bot', homeSessionState: 'ready', homeSessionId: 'session-home-bot_1',
      whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    let state: DshBotsUsageState = applyDshBotsUsage(createDshBotsUsageProjection().init(), { type: 'ignored' })
    const handle: UsageProjectionHandle = {
      stateOf: () => state,
      dispose() {},
    }
    const listeners = new Map<string, (...args: unknown[]) => unknown>()
    const fakeCtx = {
      logger: { warn() {} },
      on(name: string, listener: (...args: unknown[]) => unknown) {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      },
      effect(callback: () => () => void) {
        callback()
      },
    } as unknown as Context
    const collector = new DshBotsUsageCollector(fakeCtx, {
      store,
      registration: Promise.resolve(handle),
      now: () => 9000,
    })
    await collector.ready()
    const sessionEvent = listeners.get('session/event')
    assert.ok(sessionEvent)
    const session = { id: 'session-home-bot_1' }

    // First assistant usage plus turn/end updates the preview cache.
    state = applyDshBotsUsage(state, {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: 'First reply' }] },
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 },
      },
    })
    state = applyDshBotsUsage(state, { type: 'turn/end', data: { turn: 1 } })
    sessionEvent(session, { type: 'turn/end', data: { turn: 1 }, time: 1234 })
    await collector.whenCaptured()
    assert.deepEqual(collector.previewOf('session-home-bot_1'), { text: 'First reply', at: 1234 })
    assert.equal(collector.peek('session-home-bot_1')?.state.turns, 1)

    // A tool/result trigger folds toolCalls without creating a usage ledger row.
    state = applyDshBotsUsage(state, { type: 'tool/result', data: { turn: 1, step: 1 } })
    sessionEvent(session, { type: 'tool/result', data: { turn: 1, step: 1 }, time: 1300 })
    await collector.whenCaptured()
    assert.equal(collector.peek('session-home-bot_1')?.state.toolCalls, 1)

    // Second turn updates the preview; unrelated events and non-Home sessions do not change it.
    state = applyDshBotsUsage(state, {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: 'Second reply' }] },
        usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    })
    state = applyDshBotsUsage(state, { type: 'turn/end', data: { turn: 2 } })
    sessionEvent(session, { type: 'turn/end', data: { turn: 2 }, time: 1400 })
    await collector.whenCaptured()
    assert.deepEqual(collector.previewOf('session-home-bot_1'), { text: 'Second reply', at: 1400 })
    sessionEvent(session, { type: 'user/message', data: {}, time: 1500 })
    sessionEvent(session, { type: 'tool/call', data: {}, time: 1500 })
    sessionEvent({ id: 'some-other-session' }, { type: 'turn/end', data: { turn: 9 }, time: 1600 })
    await collector.whenCaptured()
    assert.deepEqual(collector.previewOf('session-home-bot_1'), { text: 'Second reply', at: 1400 })
    // R3 retired the activity_usage ledger: the domain declares no such table.
    assert.throws(() => domain.table('activity_usage' as never))
    collector.dispose()
    await harness.dispose()
  } finally {
    rmSync(botsRoot, { recursive: true, force: true })
  }
})

test('apply registers the host-only dsh-bots-usage unit and subscribes projection changes without wire exposure', async () => {
  const harness = await createStorageHarness()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-usage-'))
  const captured: Array<Record<string, unknown>> = []
  let timelineListener: unknown
  try {
    provide(harness.ctx, 'storageDomain', harness.facility)
    for (const service of REQUIRED_STUB_SERVICES) {
      if (service === 'sessionProjections') continue
      provide(harness.ctx, service, {})
    }
    provide(harness.ctx, 'sessionProjections', {
      register(definition: unknown) {
        captured.push(definition as Record<string, unknown>)
        return Promise.resolve({
          stateOf: () => applyDshBotsUsage(createDshBotsUsageProjection().init(), null),
          dispose() {},
        })
      },
      onEventChanged(listener: unknown) {
        timelineListener = listener
        return () => { timelineListener = undefined }
      },
    })
    const fork = await harness.ctx.plugin(BotsPlugin as never, { botsRoot } as never)
    await settle()
    const usageDef = captured.find(definition => definition.key === 'dsh-bots-usage')
    assert.ok(usageDef)
    assert.equal(usageDef.stateVersion, 1)
    assert.equal(Object.hasOwn(usageDef, 'wire'), false)
    assert.equal(typeof usageDef.apply, 'function')
    assert.equal(typeof usageDef.init, 'function')
    assert.equal(typeof usageDef.schema, 'undefined')
    assert.equal(typeof usageDef.stateSchema, 'object')
    const initial = (usageDef.init as () => DshBotsUsageState)()
    assert.equal((usageDef.apply as (state: DshBotsUsageState, event: unknown) => DshBotsUsageState)(initial, { type: 'unknown' }), initial)
    void timelineListener
    await (fork as unknown as { dispose(): Promise<void> | void }).dispose()
    await settle()
  } finally {
    await harness.dispose()
    rmSync(botsRoot, { recursive: true, force: true })
  }
})

test('Config defaults remain resolved for usage-independent host tests', () => {
  assert.equal(Config({} as BotsConfig).enabled, true)
})
