import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import {
  WORKER_TOOL_NAMES,
  createWorkerTools,
} from '../src/host/worker-tools.ts'
import { createBotToolkit, installBotToolGuard } from '../src/host/toolkit.ts'
import { provide } from './support.ts'
import { createPresetToolsHarness } from './preset-tools-support.ts'

function allToolDefinitions() {
  return [
    ...createWorkerTools({ store: {} as never, workers: {} as never }),
  ]
}

async function mountRealRegistry(): Promise<Context> {
  const ctx = new Context()
  provide(ctx, 'systemPrompt', {
    tools() { return () => undefined },
    section() { return () => undefined },
    getSectionOrder() { return 0 },
  })
  await (ctx as unknown as { plugin(fn: unknown, cfg?: unknown): Promise<unknown> }).plugin(ToolRuntime, {})
  ctx.tools.setRoot(new NativeToolRegistry())
  return ctx
}

test('preset-tools registers the single dispatch_worker tool only on Bot Home agents and releases both ways', async () => {
  const definitions = allToolDefinitions()
  const names = definitions.map(definition => definition.name)
  assert.deepEqual(names, [...WORKER_TOOL_NAMES])
  assert.deepEqual(names, ['dispatch_worker'])
  const harness = createPresetToolsHarness(definitions)
  try {
    // Bot Home agent of the preset: tools register on agent.ctx.
    const home = harness.agent('home-1', 'matter-bot', true)
    await harness.emitCreated(home)
    assert.deepEqual(home.ctx.registered, names)

    // Ordinary matter-bot session (non-Home): registers nothing.
    const ordinary = harness.agent('chat-1', 'matter-bot', false)
    await harness.emitCreated(ordinary)
    assert.deepEqual(ordinary.ctx.registered, [])

    // matter-worker and standard: registers nothing.
    const worker = harness.agent('worker-1', 'matter-worker', false)
    await harness.emitCreated(worker)
    assert.deepEqual(worker.ctx.registered, [])
    const standard = harness.agent('std-1', 'standard', false)
    await harness.emitCreated(standard)
    assert.deepEqual(standard.ctx.registered, [])

    // Agent disposal removes the tools through agent.ctx.effect.
    await harness.emitDisposed(home)
    assert.deepEqual(home.ctx.registered, [])
    assert.equal(home.ctx.disposed, true)

    // Plugin teardown also removes tools from live agents.
    const home2 = harness.agent('home-2', 'matter-bot', true)
    await harness.emitCreated(home2)
    assert.deepEqual(home2.ctx.registered, names)
    await harness.dispose()
    assert.deepEqual(home2.ctx.registered, [])
  } finally {
    await harness.dispose()
  }
})

test('four-context final visible tool snapshot through real preset scopes and tools registry', async () => {
  const definitions = allToolDefinitions()
  const ctx = await mountRealRegistry()
  const keys = {
    home: { id: 'snapshot-home' },
    ordinary: { id: 'snapshot-ordinary' },
    worker: { id: 'snapshot-worker' },
    standard: { id: 'snapshot-standard' },
  }
  let presetScope!: ReturnType<typeof createScope>
  let homeScope!: ReturnType<typeof createScope>
  let ordinaryScope!: ReturnType<typeof createScope>
  let workerScope!: ReturnType<typeof createScope>
  let standardScope!: ReturnType<typeof createScope>
  await ctx.plugin(Object.assign((inner: Context) => {
    presetScope = createScope(inner, { id: 'preset-matter-bot' })
    homeScope = createScope(inner, keys.home)
    ordinaryScope = createScope(inner, keys.ordinary)
    workerScope = createScope(inner, keys.worker)
    standardScope = createScope(inner, keys.standard)
  }, { inject: ['tools'] }))

  // The preset row's own plugin context registers preset-wide tools (none in
  // R1) and the toolkit's Home tools are installed per Bot Home agent.
  const toolkit = createBotToolkit({
    ctx,
    ready: Promise.resolve({
      table: (name: string) => ({
        entries: () => (name === 'bots'
          ? [['bot_1', { id: 'bot_1', homeSessionId: 'snapshot-home' }] as [string, unknown]]
          : [])[Symbol.iterator](),
      }),
    }) as never,
    presetTools: [],
    homeTools: definitions,
  })
  installBotToolGuard(ctx, toolkit)
  await new Promise(resolve => setTimeout(resolve, 0))
  // Preset-wide Bot layer tools would be registered through presetScope.ctx;
  // in R1 every retained tool is a Home-only action installed on agent.ctx.
  for (const definition of toolkit.presetTools) presetScope.ctx.tools.register(definition)
  for (const definition of toolkit.homeTools) homeScope.ctx.tools.register(definition)

  const visible = (scope: object): string[] => {
    try {
      return ctx.tools.getAll(scope).map(tool => tool.name)
    } catch (error) {
      // A scope whose chain lacks a selected root reports unavailable; treat as empty-for-Bot check.
      if ((error as { code?: string }).code === 'TOOL_REGISTRY_UNAVAILABLE') return []
      throw error
    }
  }
  const prefixOf = (toolNames: readonly string[], prefix: string): string[] =>
    toolNames.filter(name => name.startsWith(prefix)).sort()

  const homeNames = visible(keys.home)
  const ordinaryNames = visible(keys.ordinary)
  const workerNames = visible(keys.worker)
  const standardNames = visible(keys.standard)

  // R5 Bot Home sees only the single dispatch_worker entry; the self-built
  // bot_group_* tools are deleted (Agent Channel carries group communication).
  assert.deepEqual(prefixOf(homeNames, 'activity_'), [])
  assert.deepEqual(prefixOf(homeNames, 'worker_'), [])
  assert.deepEqual(homeNames.filter(name => name === 'dispatch_worker'), ['dispatch_worker'])
  assert.deepEqual(prefixOf(homeNames, 'bot_group_'), [])
  assert.equal(homeNames.length, 1)

  // Ordinary matter-bot session, matter-worker, and standard see none.
  for (const [label, names] of [['ordinary', ordinaryNames], ['worker', workerNames], ['standard', standardNames]] as const) {
    assert.deepEqual(prefixOf(names, 'activity_'), [], `${label} sees no activity_*`)
    assert.deepEqual(prefixOf(names, 'worker_'), [], `${label} sees no worker_*`)
    assert.deepEqual(names.filter(name => name === 'dispatch_worker'), [], `${label} sees no dispatch_worker`)
    assert.deepEqual(prefixOf(names, 'bot_group_'), [], `${label} sees no bot_group_*`)
    assert.equal(names.length, 0, `${label} sees no Bot tools`)
  }

  // The root (unscoped) view sees no Bot tools either.
  assert.deepEqual(ctx.tools.getAll().map(tool => tool.name), [])

  // Ownership guard denies a non-Home agent, allows the Home owner, and never
  // checks a preset id string: even a `standard`-labelled Home agent is allowed.
  const guard = toolkit.guard({
    agent: { id: 'ordinary', session: { id: 'ordinary', header: { agentPreset: 'matter-bot' } } },
    name: 'dispatch_worker',
    arguments: {},
  })
  assert.equal(typeof guard === 'object' ? guard.info.code : undefined, 'bots/forbidden')
  assert.equal(toolkit.guard({
    agent: { id: 'snapshot-home', session: { id: 'snapshot-home', header: { agentPreset: 'standard' } } },
    name: 'dispatch_worker',
    arguments: {},
  }), undefined)

  await homeScope.dispose()
  await ordinaryScope.dispose()
  await workerScope.dispose()
  await standardScope.dispose()
  await presetScope.dispose()
  toolkit.dispose()
})

test('ownership guard checks Bot Home identity, owned WorkerRun/issue, and ignores unrelated tools', async () => {
  const definitions = allToolDefinitions()
  const rows: Record<string, Array<[string, unknown]>> = {
    bots: [
      ['bot-home-a', { id: 'bot-home-a', homeSessionId: 'home-a' }],
      ['bot-home-b', { id: 'bot-home-b', homeSessionId: 'home-b' }],
    ],
    worker_runs: [
      ['wr_a', { workerRunId: 'wr_a', botId: 'bot-home-a', issueId: 'ISS-A' }],
      ['wr_b', { workerRunId: 'wr_b', botId: 'bot-home-b', issueId: 'ISS-B' }],
    ],
  }
  const ctx = new Context()
  const toolkit = createBotToolkit({
    ctx,
    ready: Promise.resolve({
      table: (name: string) => ({
        entries: () => (rows[name] ?? [])[Symbol.iterator](),
      }),
    }) as never,
    homeTools: definitions,
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  const asBot = (sessionId: string) => ({ id: sessionId, session: { id: sessionId, header: { agentPreset: 'matter-bot' } } })

  // Non-Home agent: denied even when its preset header is matter-bot.
  const notHome = toolkit.guard({ agent: asBot('ordinary-chat'), name: 'dispatch_worker', arguments: {} })
  assert.equal(typeof notHome === 'object' ? notHome.info.code : undefined, 'bots/forbidden')
  assert.equal(typeof notHome === 'object' ? notHome.info.reason : undefined, 'not-a-bot-session')

  // Unrelated tool names are never inspected.
  assert.equal(toolkit.guard({ agent: asBot('ordinary-chat'), name: 'read_file', arguments: {} }), undefined)

  // A Home agent owns its WorkerRun/issue and is allowed.
  assert.equal(toolkit.guard({ agent: asBot('home-a'), name: 'dispatch_worker', arguments: { workerRunId: 'wr_a' } }), undefined)
  assert.equal(toolkit.guard({ agent: asBot('home-a'), name: 'dispatch_worker', arguments: { issueId: 'ISS-A' } }), undefined)

  // Cross-Bot resources are denied with distinct reasons.
  const crossIssue = toolkit.guard({ agent: asBot('home-a'), name: 'dispatch_worker', arguments: { issueId: 'ISS-B' } })
  assert.equal(typeof crossIssue === 'object' ? crossIssue.info.reason : undefined, 'issue-bound-to-other-bot')
  const crossRun = toolkit.guard({ agent: asBot('home-a'), name: 'dispatch_worker', arguments: { workerRunId: 'wr_b' } })
  assert.equal(typeof crossRun === 'object' ? crossRun.info.reason : undefined, 'worker-owned-by-other-bot')
  // Deleted bot_group_* names are no longer guarded tool names.
  assert.equal(toolkit.guard({ agent: asBot('home-b'), name: 'bot_group_send', arguments: { roomId: 'room_a', text: 'hi' } }), undefined)
  toolkit.dispose()
})
