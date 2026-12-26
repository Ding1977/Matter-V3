import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ActivityToolDefinition } from '../src/host/tools.ts'
import {
  WORKER_TOOL_NAMES,
  createWorkerTools,
  installWorkerTools,
} from '../src/host/worker-tools.ts'
import { createWorkerEnv, waitUntil } from './worker-support.ts'
import { provide } from './support.ts'

function execFor(sessionId?: string): ToolRunContext {
  const agent = sessionId === undefined ? undefined : { id: sessionId, session: { id: sessionId } }
  return { agent, signal: new AbortController().signal } as unknown as ToolRunContext
}

async function expectToolError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
    assert.fail(`expected tool failure ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
  }
}

function validateOutput(definition: ActivityToolDefinition, value: unknown): void {
  const violations = validateJsonSchemaValue(definition.output.schema as never, value as never, 'output')
  assert.deepEqual(violations, [])
}

test('worker tool surface is exactly the four coordinator worker tools with strict parameters and outputs', () => {
  assert.deepEqual([...WORKER_TOOL_NAMES], ['worker_start', 'worker_status', 'worker_stop', 'worker_send'])
  const definitions = createWorkerTools({ activity: {} as never, workers: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), [...WORKER_TOOL_NAMES])
  for (const forbidden of ['worker_create', 'worker_approve', 'worker_retry', 'worker_escalate', 'bot_group_send']) {
    assert.equal(definitions.some(definition => definition.name === forbidden), false)
    assert.equal((WORKER_TOOL_NAMES as readonly string[]).includes(forbidden), false)
  }
  for (const definition of definitions) {
    assert.ok(definition.description.length > 0)
    for (const banned of ['sidecar', 'projection', 'scheduler_jobs']) {
      assert.equal(definition.description.includes(banned), false)
    }
    assert.equal(definition.parameters.additionalProperties, undefined)
  }
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  assert.deepEqual(byName.get('worker_start')?.parameters.required, ['goal'])
  assert.deepEqual(byName.get('worker_stop')?.parameters.required, ['workerRunId'])
  assert.deepEqual(byName.get('worker_send')?.parameters.required, ['workerRunId', 'text'])
  assert.equal(byName.get('worker_status')?.parameters.required, undefined)
  const startProps = byName.get('worker_start')?.parameters.properties as Record<string, { enum?: readonly string[] }>
  assert.deepEqual(startProps.adapter?.enum, [
    'dsh-session', 'opencode2', 'claude-acp', 'codex-acp', 'orca-orcad', 'matter-channel',
  ])
})

test('worker tools enforce Bot ownership, state, idempotency, and output schemas', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const activity = await env.registerActivity({}, 'bot_1')
    const other = await env.registerActivity({}, 'bot_2')
    const defs = new Map(createWorkerTools({ activity: env.activity, workers: env.workers }).map(def => [def.name, def]))
    const bot1 = execFor('session-home-bot_1')
    const bot2 = execFor('session-home-bot_2')
    const noSession = execFor('not-a-home-session')
    const call = async (name: string, args: unknown, exec: ToolRunContext = bot1): Promise<any> => {
      const definition = defs.get(name)
      assert.ok(definition)
      const value = await definition.execute(args, exec)
      validateOutput(definition, value)
      return value
    }

    await expectToolError(call('worker_start', { goal: 'x' }, execFor()), 'TOOL_CONTEXT_UNAVAILABLE')
    await expectToolError(call('worker_start', { goal: 'x' }, noSession), 'bots/forbidden')
    await expectToolError(call('worker_start', { activityId: activity.activityId }, bot1), 'INVALID_ARGS')
    await expectToolError(call('worker_start', { goal: 'x', extra: true }, bot1), 'INVALID_ARGS')
    await expectToolError(call('worker_start', { goal: 'x', adapter: 'bogus' }, bot1), 'INVALID_ARGS')
    await expectToolError(call('worker_start', { goal: 'x', adapter: 'orca-orcad', activityId: activity.activityId }, bot1), 'agent_unavailable')
    await expectToolError(call('worker_start', { goal: 'x', activityId: other.activityId }, bot1), 'bots/forbidden')

    // Idempotent start with requestId.
    const started = await call('worker_start', {
      activityId: activity.activityId,
      goal: 'Implement feature',
      instructions: 'Keep it small',
      acceptance: 'Tests pass',
      requestId: 'start-1',
    })
    assert.equal(started.activityId, activity.activityId)
    assert.equal(started.status, 'queued')
    assert.equal(started.adapter, 'dsh-session')
    assert.equal(started.attempt, 0)
    assert.equal(typeof started.workerRunId, 'string')
    assert.equal(env.runs().length, 1)
    const replay = await call('worker_start', {
      activityId: activity.activityId,
      goal: 'Implement feature',
      instructions: 'Keep it small',
      acceptance: 'Tests pass',
      requestId: 'start-1',
    })
    assert.deepEqual(replay, started)
    assert.equal(env.runs().length, 1)
    await expectToolError(call('worker_start', {
      activityId: activity.activityId,
      goal: 'Different goal',
      requestId: 'start-1',
    }), 'bots/conflict')

    // worker_status ownership and activity listing.
    const status = await call('worker_status', { workerRunId: started.workerRunId })
    assert.equal(status.workerRun.workerRunId, started.workerRunId)
    await expectToolError(call('worker_status', { workerRunId: started.workerRunId }, bot2), 'bots/forbidden')
    await expectToolError(call('worker_status', { workerRunId: 'wr_missing' }), 'bots/not-found')
    await expectToolError(call('worker_status', {}), 'INVALID_ARGS')
    const byActivity = await call('worker_status', { activityId: activity.activityId })
    assert.equal(byActivity.total, 1)
    assert.equal(byActivity.workerRuns[0].workerRunId, started.workerRunId)
    await expectToolError(call('worker_status', { activityId: other.activityId }, bot1), 'bots/forbidden')

    // Sending to a queued worker is rejected; stopping a queued worker cancels it.
    await expectToolError(call('worker_send', { workerRunId: started.workerRunId, text: 'hello' }), 'bots/locked')
    const stopped = await call('worker_stop', { workerRunId: started.workerRunId, reason: 'replan' })
    assert.equal(stopped.status, 'canceled')
    assert.equal((await call('worker_status', { workerRunId: started.workerRunId })).workerRun.status, 'canceled')
    await expectToolError(call('worker_stop', { workerRunId: started.workerRunId }, bot2), 'bots/forbidden')

    // Active worker accepts steering.
    let resolveWait!: (status: { state: 'canceled' }) => void
    const deferred = new Promise<{ state: 'canceled' }>((resolve) => { resolveWait = resolve })
    env.fake.overrides.wait = () => deferred
    env.fake.overrides.stop = () => { resolveWait({ state: 'canceled' }) }
    const active = await call('worker_start', { activityId: activity.activityId, goal: 'Active task', requestId: 'start-active' })
    await env.scheduler.tick()
    await waitUntil(() => env.fake.waitCalls.length === 1)
    const accepted = await call('worker_send', { workerRunId: active.workerRunId, text: 'steer now' })
    assert.deepEqual(accepted, { workerRunId: active.workerRunId, accepted: true })
    assert.deepEqual(env.fake.sends[0]?.input, { kind: 'steer', text: 'steer now' })
    const activeStop = await call('worker_stop', { workerRunId: active.workerRunId, reason: 'done' })
    assert.equal(activeStop.workerRunId, active.workerRunId)
    await env.scheduler.whenIdle()
    assert.equal((await env.workers.getRun(active.workerRunId))?.state, 'canceled')
  } finally {
    await env.dispose()
  }
})

test('worker tools are restricted to Matter preset agents by masks and guard', () => {
  const definitions = createWorkerTools({ activity: {} as never, workers: {} as never })
  const registered: string[] = []
  const restrictCalls: Array<{ readonly deny?: readonly string[] }> = []
  let guard: ((exec: { readonly agent?: unknown; readonly name?: string }) => unknown) | undefined
  const ctx = new Context()
  provide(ctx, 'tools', {
    register(definition: ActivityToolDefinition) {
      registered.push(definition.name)
      return () => undefined
    },
    guard(callback: (exec: { readonly agent?: unknown; readonly name?: string }) => unknown) {
      guard = callback
      return () => undefined
    },
  })
  const standardAgent = {
    id: 'standard-agent',
    ctx: {
      preset: 'standard',
      get(name: string) {
        return name === 'tools'
          ? { restrict(filter: { readonly deny?: readonly string[] }) { restrictCalls.push(filter); return () => undefined } }
          : undefined
      },
    },
    session: { header: { agentPreset: 'standard' } },
  }
  const workerAgent = {
    id: 'worker-agent',
    ctx: {
      preset: 'matter-worker',
      get(name: string) {
        return name === 'tools'
          ? { restrict(filter: { readonly deny?: readonly string[] }) { restrictCalls.push(filter); return () => undefined } }
          : undefined
      },
    },
    session: { header: { agentPreset: 'matter-worker' } },
  }
  const matterAgent = {
    id: 'coordinator',
    ctx: { preset: 'matter', get: () => undefined },
    session: { header: { agentPreset: 'matter' } },
  }
  provide(ctx, 'agents', { list: () => [standardAgent, workerAgent, matterAgent] })
  provide(ctx, 'agentPresets', { composedPreset: (agentCtx: unknown) => (agentCtx as { preset?: string } | undefined)?.preset })
  installWorkerTools(ctx, definitions)
  assert.deepEqual(registered, [...WORKER_TOOL_NAMES])
  assert.equal(restrictCalls.length, 2)
  assert.ok(restrictCalls.every(call => JSON.stringify(call.deny) === JSON.stringify([...WORKER_TOOL_NAMES])))
  assert.ok(guard)
  assert.equal((guard({ agent: standardAgent, name: 'worker_start' }) as { info?: { code?: string } }).info?.code, 'bots/forbidden')
  assert.equal((guard({ agent: workerAgent, name: 'worker_status' }) as { info?: { code?: string } }).info?.code, 'bots/forbidden')
  assert.equal(guard({ agent: matterAgent, name: 'worker_start' }), undefined)
  assert.equal(guard({ agent: standardAgent, name: 'activity_list' }), undefined)
})
