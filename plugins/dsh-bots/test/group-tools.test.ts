import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  GROUP_TOOL_NAMES,
  createGroupTools,
  installGroupTools,
} from '../src/host/group-tools.ts'
import type { ActivityToolDefinition } from '../src/host/tools.ts'
import { createGroupEnv } from './group-support.ts'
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

test('group tool surface is exactly the three group tools with strict parameters and outputs', () => {
  assert.deepEqual([...GROUP_TOOL_NAMES], ['bot_group_send', 'bot_group_ask', 'bot_group_handoff'])
  const definitions = createGroupTools({ activity: {} as never, groups: {} as never })
  assert.deepEqual(definitions.map(definition => definition.name), [...GROUP_TOOL_NAMES])
  for (const forbidden of ['bot_group_create', 'bot_group_admin', 'worker_start', 'activity_list']) {
    assert.equal(definitions.some(definition => definition.name === forbidden), false)
    assert.equal((GROUP_TOOL_NAMES as readonly string[]).includes(forbidden), false)
  }
  for (const definition of definitions) {
    assert.ok(definition.description.length > 0)
    for (const banned of ['sidecar', 'projection', 'scheduler_jobs']) {
      assert.equal(definition.description.includes(banned), false)
    }
    assert.equal(definition.parameters.additionalProperties, undefined)
  }
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  assert.deepEqual(byName.get('bot_group_send')?.parameters.required, ['roomId', 'text'])
  assert.deepEqual(byName.get('bot_group_ask')?.parameters.required, ['roomId', 'toBotId', 'question', 'requestId'])
  assert.deepEqual(byName.get('bot_group_handoff')?.parameters.required, ['roomId', 'toBotId', 'task', 'requestId'])
})

test('group tools enforce Bot Home ownership, room membership, 8 KiB limit, mention handling, and output schemas', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    await env.seedBot('bot_c', { name: 'Carol' })
    const room = await env.groups.createRoom({
      name: 'Tools room', memberBotIds: ['bot_a', 'bot_b'], settings: { replyMode: 'mentions', maxRequestDepth: 4 },
    })
    const otherRoom = await env.groups.createRoom({ name: 'Other room', memberBotIds: ['bot_b', 'bot_c'] })
    const defs = new Map(createGroupTools({ activity: env.activity, groups: env.groups }).map(def => [def.name, def]))
    const botA = execFor('session-home-bot_a')
    const botC = execFor('session-home-bot_c')
    const call = async (name: string, args: unknown, exec: ToolRunContext = botA): Promise<any> => {
      const definition = defs.get(name)
      assert.ok(definition)
      const value = await definition.execute(args, exec)
      validateOutput(definition, value)
      return value
    }

    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'hi' }, execFor()), 'TOOL_CONTEXT_UNAVAILABLE')
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'hi' }, execFor('not-a-home-session')), 'bots/forbidden')
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'x'.repeat(8193) }), 'INVALID_ARGS')
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'hi', extra: true }), 'INVALID_ARGS')
    await expectToolError(call('bot_group_send', { roomId: otherRoom.roomId, text: 'hi' }), 'bots/forbidden')
    await expectToolError(call('bot_group_send', { roomId: 'room_missing', text: 'hi' }), 'bots/not-found')
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'hi', mentions: ['bot_c'] }), 'bots/forbidden')
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'hi', mentions: ['@Unknown'] }), 'bots/invalid')

    const sent = await call('bot_group_send', { roomId: room.roomId, text: 'hello @Bob and @Carol', mentions: ['Bob'] })
    assert.equal(sent.quiet, false)
    assert.equal(sent.effectiveFollowUps, 'queue')
    assert.deepEqual(sent.message.mentions, ['bot_b'])
    assert.deepEqual(sent.ambiguousMentions, [])
    const quiet = await call('bot_group_send', { roomId: room.roomId, text: 'NO_REPLY' })
    assert.equal(quiet.quiet, true)
    assert.equal(quiet.message, undefined)
    const messages = await env.groups.listMessages({ roomId: room.roomId })
    assert.equal(messages.length, 1)
    assert.equal(messages[0]?.text, 'hello @Bob and @Carol')

    await expectToolError(call('bot_group_ask', { roomId: room.roomId, toBotId: 'bot_b', question: 'Q?' }), 'INVALID_ARGS')
    await expectToolError(call('bot_group_ask', { roomId: room.roomId, toBotId: 'bot_c', question: 'Q?', requestId: 't_ask_c' }), 'bots/forbidden')
    await expectToolError(call('bot_group_handoff', { roomId: room.roomId, toBotId: 'bot_b', task: 'x'.repeat(8193), requestId: 't_hand_long' }), 'INVALID_ARGS')
    const ask = await call('bot_group_ask', { roomId: room.roomId, toBotId: 'bot_b', question: 'Can you check?', requestId: 't_ask_1' })
    assert.equal(ask.state, 'sent')
    assert.equal(ask.kind, 'peer')
    assert.equal(ask.depth, 1)
    const askReplay = await call('bot_group_ask', { roomId: room.roomId, toBotId: 'bot_b', question: 'Can you check?', requestId: 't_ask_1' })
    assert.deepEqual(askReplay, ask)
    const handoff = await call('bot_group_handoff', { roomId: room.roomId, toBotId: 'bot_b', task: 'Own the release', requestId: 't_hand_1' })
    assert.equal(handoff.kind, 'handoff')
    assert.equal(handoff.state, 'sent')

    // Bob (a member) can act in the room; Carol is not a member of room A.
    await expectToolError(call('bot_group_send', { roomId: room.roomId, text: 'not a member' }, botC), 'bots/forbidden')
    await expectToolError(call('bot_group_ask', { roomId: room.roomId, toBotId: 'bot_a', question: 'no', requestId: 't_ask_c2' }, botC), 'bots/forbidden')
  } finally {
    await env.dispose()
  }
})

test('group tools are restricted to Matter preset agents by masks and guard', () => {
  const definitions = createGroupTools({ activity: {} as never, groups: {} as never })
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
  installGroupTools(ctx, definitions)
  assert.deepEqual(registered, [...GROUP_TOOL_NAMES])
  assert.deepEqual(restrictCalls, [{ deny: [...GROUP_TOOL_NAMES] }])
  assert.ok(guard)
  const denied = guard({ agent: plainAgent, name: 'bot_group_send' }) as { info?: { code?: string } } | undefined
  assert.equal(denied?.info?.code, 'bots/forbidden')
  assert.equal(guard({ agent: matterAgent, name: 'bot_group_send' }), undefined)
  assert.equal(guard({ agent: plainAgent, name: 'activity_list' }), undefined)
})
