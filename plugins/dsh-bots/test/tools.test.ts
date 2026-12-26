import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  ACTIVITY_TOOL_NAMES,
  createActivityTools,
  installActivityTools,
  isMatterPresetAgent,
  type ActivityToolDefinition,
} from '../src/host/tools.ts'
import { createActivityEnv, mapExecution } from './activity-support.ts'
import { provide } from './support.ts'

function execFor(sessionId?: string): ToolRunContext {
  const agent = sessionId === undefined
    ? undefined
    : { id: sessionId, session: { id: sessionId } }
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

test('Activity tool surface is exactly the ten coordinator tools, with no create/answer/worker tools', () => {
  assert.deepEqual([...ACTIVITY_TOOL_NAMES], [
    'activity_list',
    'activity_get',
    'activity_link',
    'activity_unlink',
    'activity_transition',
    'activity_settle',
    'activity_ask',
    'activity_wait',
    'activity_promote',
    'activity_adopt',
  ])
  const definitions = createActivityTools({ activity: {} as never, transition: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), [...ACTIVITY_TOOL_NAMES])
  for (const forbidden of ['activity_create', 'activity_answer', 'worker_start', 'worker_status']) {
    assert.equal(definitions.some(definition => definition.name === forbidden), false)
    assert.equal((ACTIVITY_TOOL_NAMES as readonly string[]).includes(forbidden), false)
  }
  for (const definition of definitions) {
    assert.equal(typeof definition.description, 'string')
    assert.ok(definition.description.length > 0)
    assert.equal(definition.description.includes('sidecar'), false)
    assert.equal(definition.description.includes('projection'), false)
    assert.equal(definition.parameters.additionalProperties, undefined)
  }
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  assert.deepEqual(byName.get('activity_transition')?.parameters.required, ['activityId', 'expectedRev'])
  const transitionProps = byName.get('activity_transition')?.parameters.properties as Record<string, { enum?: readonly string[] }>
  assert.deepEqual(transitionProps.status?.enum, [
    'backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled', 'duplicate',
  ])
  assert.deepEqual(byName.get('activity_settle')?.parameters.required, ['activityId', 'expectedRev', 'outcome'])
  assert.deepEqual(byName.get('activity_ask')?.parameters.required, ['activityId', 'expectedRev', 'question'])
  assert.deepEqual(byName.get('activity_wait')?.parameters.required, ['activityId', 'expectedRev', 'reason'])
  assert.deepEqual(byName.get('activity_link')?.parameters.required, ['activityId', 'kind', 'value'])
  assert.deepEqual(byName.get('activity_promote')?.parameters.required, ['activityId', 'expectedRev'])
  assert.deepEqual(byName.get('activity_adopt')?.parameters.required, ['issueId'])
})

test('Activity tools operate only on the calling Bot, validate outputs, and enforce idempotency and guards', async () => {
  const env = await createActivityEnv({ execution: mapExecution(new Map()) })
  try {
    await env.seedBot('bot_1')
    await env.seedBot('bot_2')
    const first = await env.registerRoot()
    const second = await env.registerRoot(undefined, { title: 'Second activity' })
    const other = await env.registerRoot(undefined, {
      botId: 'bot_2',
      ownerSessionId: 'session-home-bot_2',
      title: 'Other bot activity',
    })
    const id = first.activity.activityId
    const defs = new Map(createActivityTools({ activity: env.activity, transition: env.transition }).map(def => [def.name, def]))
    const bot1Exec = execFor('session-home-bot_1')
    const otherExec = execFor('not-a-home-session')
    const call = async (name: string, args: unknown, exec: ToolRunContext = bot1Exec): Promise<any> => {
      const definition = defs.get(name)
      assert.ok(definition)
      const value = await definition.execute(args, exec)
      validateOutput(definition, value)
      return value
    }

    // Empty and ownership behavior.
    const emptyList = await call('activity_list', {}, otherExec)
    assert.deepEqual(emptyList, { activities: [], total: 0 })
    const listed = await call('activity_list', {})
    assert.equal(listed.total, 2)
    assert.deepEqual(new Set(listed.activities.map((item: any) => item.activityId)), new Set([first.activity.activityId, second.activity.activityId]))
    await expectToolError(call('activity_get', { activityId: other.activity.activityId }, bot1Exec), 'bots/forbidden')
    await expectToolError(call('activity_get', { activityId: id }, otherExec), 'bots/forbidden')
    await expectToolError(call('activity_get', { activityId: 'act_missing' }), 'bots/not-found')
    await expectToolError(call('activity_get', {}, bot1Exec), 'INVALID_ARGS')
    await expectToolError(call('activity_get', { activityId: id }, execFor()), 'TOOL_CONTEXT_UNAVAILABLE')
    const got = await call('activity_get', { activityId: id })
    assert.equal(got.activityId, id)
    assert.equal(got.displayId, '#1')
    assert.equal(got.status, 'todo')

    // Transition validates args, CAS, requestId replay, and records actor/requestId.
    await expectToolError(call('activity_transition', { activityId: id, expectedRev: 1, status: 'in_progress', extra: true }), 'INVALID_ARGS')
    await expectToolError(call('activity_transition', { activityId: id, status: 'in_progress' }), 'INVALID_ARGS')
    await expectToolError(call('activity_transition', { activityId: id, expectedRev: 0, status: 'in_progress' }), 'bots/conflict')
    const moved = await call('activity_transition', { activityId: id, expectedRev: 1, status: 'in_progress', requestId: 'tool-transition-1' })
    assert.equal(moved.status, 'in_progress')
    assert.equal(moved.rev, 2)
    const transitionEvent = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .find(event => event.requestId === 'tool-transition-1')
    assert.equal(transitionEvent?.kind, 'activity/transition')
    assert.deepEqual(transitionEvent?.actor, { kind: 'bot', id: 'bot_1' })
    const replay = await call('activity_transition', { activityId: id, expectedRev: 1, status: 'in_progress', requestId: 'tool-transition-1' })
    assert.deepEqual(replay, moved)
    await expectToolError(
      call('activity_transition', { activityId: id, expectedRev: 1, status: 'in_review', requestId: 'tool-transition-1' }),
      'bots/conflict',
    )
    await expectToolError(
      call('activity_transition', { activityId: other.activity.activityId, expectedRev: 1, status: 'in_progress' }, bot1Exec),
      'bots/forbidden',
    )
    await expectToolError(call('activity_transition', { activityId: id, expectedRev: 2, status: 'done' }), 'bots/locked')
    await expectToolError(call('activity_transition', { activityId: id, expectedRev: 2, blocker: { kind: 'bogus' } }), 'INVALID_ARGS')

    // Ask / wait set blockers; ask records mail owed and generated requestId; output validates.
    const asked = await call('activity_ask', { activityId: id, expectedRev: 2, question: 'Which path?', options: ['path-a', 'path-b'] })
    assert.equal(asked.blocker?.kind, 'human')
    assert.equal(typeof asked.blocker?.askEventId, 'string')
    assert.equal(asked.status, 'in_progress')
    const askEvent = [...env.domain.table('activity_events').entries()]
      .map(([, event]) => event)
      .find(event => event.eventId === asked.blocker.askEventId)
    assert.equal(askEvent?.mail, 'owed')
    assert.match(askEvent?.requestId ?? '', /^req_/)
    const waited = await call('activity_wait', { activityId: second.activity.activityId, expectedRev: 1, reason: 'CI running', wakeRef: 'ci:7' })
    assert.equal(waited.blocker?.kind, 'external')
    assert.equal(waited.blocker?.reason, 'CI running')
    assert.equal(waited.blocker?.wakeRef, 'ci:7')
    const filteredList = await call('activity_list', { blockerKind: 'human' })
    assert.equal(filteredList.total, 1)
    assert.equal(filteredList.activities[0]?.activityId, id)
    const limited = await call('activity_list', { limit: 1 })
    assert.equal(limited.activities.length, 1)
    assert.equal(limited.total, 2)

    // Settle requires cleared blocker and done evidence.
    await expectToolError(call('activity_settle', { activityId: id, expectedRev: 3, outcome: 'done', evidence: 'ok' }), 'bots/locked')
    const cleared = await call('activity_transition', { activityId: id, expectedRev: 3, blocker: null })
    assert.equal(cleared.blocker, null)
    assert.equal(cleared.rev, 4)
    await expectToolError(call('activity_settle', { activityId: id, expectedRev: 4, outcome: 'done' }), 'bots/locked')
    const settled = await call('activity_settle', { activityId: id, expectedRev: 4, outcome: 'done', evidence: 'Report linked' })
    assert.equal(settled.status, 'done')
    assert.equal(settled.rev, 5)
    assert.equal(settled.blocker, null)

    // Link / unlink idempotency and requestId replay.
    const linked = await call('activity_link', { activityId: second.activity.activityId, kind: 'pr', value: 'https://example.test/pr/2', label: 'PR 2', requestId: 'tool-link-1' })
    assert.equal(linked.created, true)
    assert.equal(linked.link.kind, 'pr')
    const linkedAgain = await call('activity_link', { activityId: second.activity.activityId, kind: 'pr', value: 'https://example.test/pr/2', label: 'PR 2', requestId: 'tool-link-1' })
    assert.deepEqual(linkedAgain, linked)
    const linkedNewRequest = await call('activity_link', { activityId: second.activity.activityId, kind: 'pr', value: 'https://example.test/pr/2', label: 'ignored' })
    assert.equal(linkedNewRequest.created, false)
    assert.equal(linkedNewRequest.link.linkId, linked.link.linkId)
    await expectToolError(call('activity_link', { activityId: other.activity.activityId, kind: 'url', value: 'x' }, bot1Exec), 'bots/forbidden')
    await expectToolError(call('activity_link', { activityId: second.activity.activityId, kind: 'nope', value: 'x' }), 'INVALID_ARGS')
    const unlinked = await call('activity_unlink', { activityId: second.activity.activityId, kind: 'pr', value: 'https://example.test/pr/2' })
    assert.equal(unlinked.removed, true)
    const unlinkedAgain = await call('activity_unlink', { activityId: second.activity.activityId, kind: 'pr', value: 'https://example.test/pr/2' })
    assert.equal(unlinkedAgain.removed, false)
    assert.equal((await call('activity_get', { activityId: second.activity.activityId })).links.length, 0)

    // By issueId lookup works only for owned Activities.
    const record = await env.activity.requireSidecar(id)
    await env.domain.table('activity_sidecar').put(id, { ...record, issueId: 'ISS-77' } as never)
    const byIssue = await call('activity_get', { issueId: 'ISS-77' })
    assert.equal(byIssue.activityId, id)
    assert.equal(byIssue.displayId, 'ISS-77')
    assert.equal((await call('activity_list', { status: 'done' })).total, 1)
  } finally {
    await env.dispose()
  }
})

test('Activity tools are restricted to Matter preset agents by masks and guard', () => {
  const definitions = createActivityTools({ activity: {} as never, transition: {} as never })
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
  const plainAgent = {
    id: 'plain',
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
  const matterAgent = {
    id: 'coordinator',
    ctx: { preset: 'matter', get: () => undefined },
    session: { header: { agentPreset: 'matter' } },
  }
  provide(ctx, 'agents', { list: () => [plainAgent, matterAgent] })
  provide(ctx, 'agentPresets', { composedPreset: (agentCtx: unknown) => (agentCtx as { preset?: string } | undefined)?.preset })
  installActivityTools(ctx, definitions)
  assert.deepEqual(registered, [...ACTIVITY_TOOL_NAMES])
  assert.deepEqual(restrictCalls, [{ deny: [...ACTIVITY_TOOL_NAMES] }])
  assert.ok(guard)
  const denied = guard({ agent: plainAgent, name: 'activity_list' }) as { info?: { code?: string } } | undefined
  assert.equal(denied?.info?.code, 'bots/forbidden')
  assert.equal(guard({ agent: matterAgent, name: 'activity_list' }), undefined)
  assert.equal(guard({ agent: plainAgent, name: 'some_other_tool' }), undefined)
  assert.equal(isMatterPresetAgent({ get: () => undefined }, {
    session: { header: { agentPreset: 'matter' } },
  }), true)
  assert.equal(isMatterPresetAgent({ get: () => undefined }, {
    session: { header: { agentPreset: 'standard' } },
  }), false)
})
