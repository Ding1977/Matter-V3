import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BotToolDefinition } from '../src/host/tool-types.ts'
import {
  WORKER_TOOL_NAMES,
  createWorkerTools,
} from '../src/host/worker-tools.ts'
import { createBotToolkit } from '../src/host/toolkit.ts'
import { createWorkerEnv } from './worker-support.ts'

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

function validateOutput(definition: BotToolDefinition, value: unknown): void {
  const violations = validateJsonSchemaValue(definition.output.schema as never, value as never, 'output')
  assert.deepEqual(violations, [])
}

test('worker tool surface is the single dispatch_worker entry with strict parameters and bounded output', () => {
  assert.deepEqual([...WORKER_TOOL_NAMES], ['dispatch_worker'])
  const definitions = createWorkerTools({ store: {} as never, workers: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), ['dispatch_worker'])
  // R4 removed the four worker_* tools: only dispatch_worker remains.
  for (const forbidden of ['worker_start', 'worker_status', 'worker_stop', 'worker_send', 'worker_create', 'worker_approve', 'worker_retry', 'worker_escalate', 'bot_group_send']) {
    assert.equal(definitions.some(definition => definition.name === forbidden), false)
  }
  const [definition] = definitions
  assert.ok(definition !== undefined)
  assert.ok(definition.description.length > 0)
  for (const banned of ['sidecar', 'projection', 'scheduler_jobs']) {
    assert.equal(definition.description.includes(banned), false)
  }
  assert.equal(definition.parameters.additionalProperties, undefined)
  // Two-stage style is not used: the single entry takes the dispatch fields directly.
  const allProps = (definition.parameters.properties ?? {}) as Record<string, unknown>
  assert.equal(allProps['action'], undefined)
  assert.deepEqual(definition.parameters.required, ['goal'])
  const props = definition.parameters.properties as Record<string, { enum?: readonly string[]; type?: string }>
  assert.deepEqual(props.adapter?.enum, [
    'dsh-session', 'opencode2', 'claude-acp', 'codex-acp', 'orca-orcad', 'matter-channel',
  ])
  assert.equal(props.issueId?.type, 'string')
  assert.equal(props.goal?.type, 'string')
  assert.equal(props.repo?.type, 'string')
  const outputProps = (definition.output.schema as { properties?: Record<string, { type?: string }> }).properties ?? {}
  assert.equal(outputProps.workerRunId?.type, 'string')
  assert.equal(outputProps.status?.type, 'string')
  assert.equal('workerRuns' in outputProps, false, 'dispatch output carries no run listing; status is read from listWorkerRuns')
})

test('dispatch_worker enforces Bot ownership, validation, idempotency, and output schema', async () => {
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const bind = async (botId: string, issueId: string): Promise<void> => {
      await env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
        linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: 1,
      } as never)
    }
    await bind('bot_1', 'ISS-1')
    await bind('bot_2', 'ISS-2')
    const definition = createWorkerTools({ store: env.store, workers: env.workers })[0]
    assert.ok(definition)
    const bot1 = execFor('session-home-bot_1')
    const bot2 = execFor('session-home-bot_2')
    const noSession = execFor('not-a-home-session')
    const call = async (args: unknown, exec: ToolRunContext = bot1): Promise<any> => {
      const value = await definition.execute(args, exec)
      validateOutput(definition, value)
      return value
    }

    await expectToolError(call({ goal: 'x' }, execFor()), 'TOOL_CONTEXT_UNAVAILABLE')
    await expectToolError(call({ goal: 'x' }, noSession), 'bots/forbidden')
    await expectToolError(call({ issueId: 'ISS-1' }, bot1), 'INVALID_ARGS')
    await expectToolError(call({ goal: 'x', extra: true }, bot1), 'INVALID_ARGS')
    await expectToolError(call({ goal: 'x', adapter: 'bogus' }, bot1), 'INVALID_ARGS')
    await expectToolError(call({ goal: 'x', adapter: 'orca-orcad', issueId: 'ISS-1' }, bot1), 'agent_unavailable')
    await expectToolError(call({ goal: 'x', issueId: 'ISS-2' }, bot1), 'bots/forbidden')

    // Idempotent dispatch with requestId.
    const started = await call({
      issueId: 'ISS-1',
      goal: 'Implement feature',
      instructions: 'Keep it small',
      acceptance: 'Tests pass',
      requestId: 'dispatch-1',
    })
    assert.equal(started.issueId, 'ISS-1')
    assert.equal(started.status, 'queued')
    assert.equal(typeof started.workerRunId, 'string')
    assert.equal('sessionId' in started, false, 'queued run has no worker session yet')
    assert.equal(env.runs().length, 1)
    const replay = await call({
      issueId: 'ISS-1',
      goal: 'Implement feature',
      instructions: 'Keep it small',
      acceptance: 'Tests pass',
      requestId: 'dispatch-1',
    })
    assert.deepEqual(replay, started)
    assert.equal(env.runs().length, 1)
    await expectToolError(call({
      issueId: 'ISS-1',
      goal: 'Different goal',
      requestId: 'dispatch-1',
    }), 'bots/conflict')

    // Cross-Bot dispatch is refused through the worker service ownership check.
    await expectToolError(call({ issueId: 'ISS-2', goal: 'Other bot issue' }, bot1), 'bots/forbidden')
    await expectToolError(call({ issueId: 'ISS-1', goal: 'Other bot issue' }, bot2), 'bots/forbidden')

    // The queue handler executes the real worker_start job and settles through the adapter.
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(started.workerRunId)
    assert.equal(settled?.state, 'succeeded')
    assert.equal(settled?.status, 'succeeded')
    assert.equal(typeof settled?.sessionId, 'string')
    assert.equal(typeof settled?.result?.summary, 'string')
  } finally {
    await env.dispose()
  }
})

test('dispatch_worker is visible only in Bot Home; the ownership guard denies non-Home sessions', async () => {
  const definitions = createWorkerTools({ store: {} as never, workers: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), ['dispatch_worker'])
  const ctx = new Context()
  const toolkit = createBotToolkit({
    ctx,
    ready: Promise.resolve({
      table: (name: string) => ({
        entries: () => (name === 'bots'
          ? [['bot_1', { id: 'bot_1', homeSessionId: 'session-home-bot_1' }] as [string, unknown]]
          : [])[Symbol.iterator](),
      }),
    }) as never,
    homeTools: definitions,
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(toolkit.guard({ agent: { id: 'session-home-bot_1', session: { id: 'session-home-bot_1' } }, name: 'dispatch_worker', arguments: {} }), undefined)
  for (const preset of ['standard', 'matter-worker', 'matter-bot']) {
    const denied = toolkit.guard({ agent: { id: 'not-home', session: { id: 'not-home', header: { agentPreset: preset } } }, name: 'dispatch_worker', arguments: {} })
    assert.equal(typeof denied === 'object' ? denied.info.code : undefined, 'bots/forbidden', `${preset} without Home is denied`)
  }
  assert.equal(toolkit.guard({ agent: { id: 'not-home', session: { id: 'not-home' } }, name: 'activity_list', arguments: {} }), undefined)
  toolkit.dispose()
})
