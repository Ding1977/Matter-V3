import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { parseDocument } from 'yaml'
import {
  ACTIVITY_TOOL_NAMES,
  createActivityTools,
  installActivityTools,
  type ActivityToolDefinition,
} from '../src/host/tools.ts'
import {
  BOT_TO_BOT_HOP_LIMIT,
  LOOP_GUARD_BASELINE,
  QUIET_REPLY_MARKER,
  isBotHopLimitExceeded,
  isQuietReply,
} from '../src/host/guardrails.ts'
import { provide } from './support.ts'

const root = join(import.meta.dirname, '..')

interface PatchRow {
  id?: string
  name?: string
  config?: Record<string, unknown>
  insert?: PatchRow[]
  plugins?: PatchPlugin[]
}

interface PatchPlugin {
  id: string
  name: string
  config?: Record<string, unknown>
  disabled?: unknown
}

function loadPatch(): PatchRow[] {
  const text = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const doc = parseDocument(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ js: value }) }],
  })
  assert.deepEqual(doc.errors, [])
  return doc.toJSON() as PatchRow[]
}

function presetPlugins(presetId: string): readonly PatchPlugin[] {
  const rows = loadPatch()
  const insert = rows.find(row => Array.isArray(row.insert))?.insert ?? []
  const preset = insert.find(row => row.id === `preset-${presetId}`)
  assert.ok(preset?.config)
  return preset.config.plugins as readonly PatchPlugin[]
}

test('cordis.patch.yml pins the §6.2 repeat-tool-reminder baseline on the installed base row', () => {
  const rows = loadPatch()
  const guardRow = rows.find(row => row.id === 'repeat-tool-reminder')
  assert.ok(guardRow)
  assert.equal(guardRow.name, '@deepseek-ai/dsh-repeat-tool-reminder')
  assert.deepEqual(guardRow.config, {
    thresholds: [...LOOP_GUARD_BASELINE.thresholds],
    include: [],
    exclude: [...LOOP_GUARD_BASELINE.exclude],
    restartCountAfter: [...LOOP_GUARD_BASELINE.restartCountAfter],
    argumentsPreviewChars: LOOP_GUARD_BASELINE.argumentsPreviewChars,
  })
  // No second per-preset detector row (that would duplicate reminders).
  for (const presetId of ['matter', 'matter-worker']) {
    assert.equal(presetPlugins(presetId).some(plugin => plugin.name.includes('repeat-tool-reminder')), false)
  }
})

test('presets keep interrupt_agent off, schedule tools only on the coordinator, and never pre-register worker/group tools', () => {
  const matter = presetPlugins('matter')
  const worker = presetPlugins('matter-worker')
  const matterById = new Map(matter.map(plugin => [plugin.id, plugin]))
  const workerById = new Map(worker.map(plugin => [plugin.id, plugin]))

  assert.equal(matterById.get('tool-subagent-control')?.config?.interrupt, false)
  assert.equal(matterById.has('tool-schedule'), true, 'coordinator keeps schedule tools')
  assert.equal(workerById.has('tool-schedule'), false, 'matter-worker has no scheduling tools')
  assert.equal(workerById.has('tool-subagent-control'), false)
  assert.equal(workerById.has('tool-ask-user'), false)
  assert.equal(matter.some(plugin => plugin.name.includes('worker')), false)
  assert.equal(worker.some(plugin => plugin.name.includes('repeat-tool-reminder')), false)

  // The plugin registers only the eight Activity tools; no S5/S6 tools leak in.
  const definitions = createActivityTools({ activity: {} as never, transition: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), [...ACTIVITY_TOOL_NAMES])
  for (const forbidden of ['worker_start', 'worker_status', 'worker_stop', 'worker_send', 'bot_group_ask', 'bot_group_handoff', 'schedule_create']) {
    assert.equal(definitions.some(definition => definition.name === forbidden), false)
  }
})

test('Activity tool guard rejects matter-worker agents and allows matter preset agents', () => {
  const definitions = createActivityTools({ activity: {} as never, transition: {} as never })
  let guard: ((exec: { readonly agent?: unknown; readonly name?: string }) => unknown) | undefined
  const ctx = new Context()
  provide(ctx, 'tools', {
    register(_definition: ActivityToolDefinition) { return () => undefined },
    guard(callback: (exec: { readonly agent?: unknown; readonly name?: string }) => unknown) {
      guard = callback
      return () => undefined
    },
  })
  const workerAgent = {
    id: 'worker',
    ctx: { preset: 'matter-worker', get: () => undefined },
    session: { header: { agentPreset: 'matter-worker' } },
  }
  const matterAgent = {
    id: 'coordinator',
    ctx: { preset: 'matter', get: () => undefined },
    session: { header: { agentPreset: 'matter' } },
  }
  provide(ctx, 'agents', { list: () => [workerAgent, matterAgent] })
  provide(ctx, 'agentPresets', { composedPreset: (agentCtx: unknown) => (agentCtx as { preset?: string } | undefined)?.preset })
  installActivityTools(ctx, definitions)
  assert.ok(guard)
  const denied = guard({ agent: workerAgent, name: 'activity_list' }) as { info?: { code?: string } } | undefined
  assert.equal(denied?.info?.code, 'bots/forbidden')
  assert.equal(guard({ agent: matterAgent, name: 'activity_list' }), undefined)
  assert.equal(guard({ agent: workerAgent, name: 'worker_status' }), undefined, 'guard only owns Activity tool names')
})

test('quiet reply marker, hop limit placeholder, and repeat-tool-reminder behavior match §6.2', async () => {
  assert.equal(QUIET_REPLY_MARKER, 'NO_REPLY')
  assert.equal(isQuietReply('NO_REPLY'), true)
  assert.equal(isQuietReply('  NO_REPLY\n'), true)
  assert.equal(isQuietReply('NO_REPLY!'), false)
  assert.equal(isQuietReply('All work completed.'), false)
  assert.equal(BOT_TO_BOT_HOP_LIMIT, 4)
  assert.equal(isBotHopLimitExceeded(4), false)
  assert.equal(isBotHopLimitExceeded(5), true)
  assert.equal(isBotHopLimitExceeded(0), false)

  const moduleName = '@deepseek-ai/dsh-repeat-tool-reminder'
  const mod = await import(moduleName) as {
    apply(ctx: unknown, config: Record<string, unknown>): void
    Config(input: Record<string, unknown>): Record<string, unknown>
  }
  const parsed = mod.Config({
    thresholds: [...LOOP_GUARD_BASELINE.thresholds],
    include: [],
    exclude: [...LOOP_GUARD_BASELINE.exclude],
    restartCountAfter: [...LOOP_GUARD_BASELINE.restartCountAfter],
    argumentsPreviewChars: LOOP_GUARD_BASELINE.argumentsPreviewChars,
  })
  assert.deepEqual(parsed, {
    thresholds: [3, 5, 8],
    include: [],
    exclude: ['todo_write', 'team_task_update', 'update_goal'],
    restartCountAfter: ['wait_agent', 'job_output', 'ask_user_question'],
    argumentsPreviewChars: 500,
  })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const fakeCtx = {
    on(event: string, handler: (...args: unknown[]) => unknown) {
      handlers.set(event, handler)
      return () => undefined
    },
  }
  mod.apply(fakeCtx, parsed)
  const post = handlers.get('tools/post-execute')
  assert.ok(post)
  const call = async (
    agent: { readonly id: string },
    name: string,
    args: unknown = { activityId: 'act_1' },
    isError = false,
  ): Promise<{ readonly additionalContexts?: readonly { readonly source?: { readonly kind?: string; readonly form?: string }; readonly content?: readonly { readonly text?: string }[] }[] }> => {
    const exec = { agent, parent: undefined, name, arguments: args }
    const result = await post(exec, { isError }, async () => ({})) as {
      readonly additionalContexts?: readonly { readonly source?: { readonly kind?: string; readonly form?: string }; readonly content?: readonly { readonly text?: string }[] }[]
    }
    return result
  }
  const textOf = (result: Awaited<ReturnType<typeof call>>): string =>
    (result.additionalContexts ?? []).flatMap(context => (context.content ?? []).map(block => block.text ?? '')).join('')
  const repeatingAgent = { id: 'agent-1' }
  assert.equal((await call(repeatingAgent, 'activity_get')).additionalContexts, undefined)
  assert.equal((await call(repeatingAgent, 'activity_get')).additionalContexts, undefined)
  const third = await call(repeatingAgent, 'activity_get')
  assert.equal(third.additionalContexts?.length, 1)
  assert.equal(third.additionalContexts?.[0]?.source?.kind, 'repeat-tool-reminder')
  assert.equal(third.additionalContexts?.[0]?.source?.form, 'notice')
  assert.ok(textOf(third).includes('repeating the exact same tool call'))
  assert.equal((await call(repeatingAgent, 'activity_get')).additionalContexts, undefined)
  const fifth = await call(repeatingAgent, 'activity_get')
  assert.equal(fifth.additionalContexts?.length, 1)
  assert.ok(textOf(fifth).includes('consecutive_calls: 5'))
  assert.equal((await call(repeatingAgent, 'activity_get')).additionalContexts, undefined)
  assert.equal((await call(repeatingAgent, 'activity_get')).additionalContexts, undefined)
  const eighth = await call(repeatingAgent, 'activity_get')
  assert.equal(eighth.additionalContexts?.length, 1)
  assert.ok(textOf(eighth).includes('consecutive_calls: 8'))

  for (const excluded of ['todo_write', 'team_task_update', 'update_goal']) {
    const agent = { id: `excluded-${excluded}` }
    for (let index = 0; index < 4; index += 1) {
      assert.equal((await call(agent, excluded, {})).additionalContexts, undefined)
    }
  }
  const resetAgent = { id: 'reset-agent' }
  await call(resetAgent, 'activity_get')
  await call(resetAgent, 'activity_get')
  assert.equal((await call(resetAgent, 'wait_agent', {}, false)).additionalContexts, undefined)
  assert.equal((await call(resetAgent, 'activity_get')).additionalContexts, undefined)
  assert.equal((await call(resetAgent, 'activity_get')).additionalContexts, undefined)
  const afterResetThird = await call(resetAgent, 'activity_get')
  assert.equal(afterResetThird.additionalContexts?.length, 1)
  assert.ok(textOf(afterResetThird).includes('repeating the exact same tool call'))
})
