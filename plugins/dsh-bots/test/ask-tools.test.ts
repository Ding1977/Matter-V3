import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateJsonSchemaValue, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BotToolDefinition } from '../src/host/tool-types.ts'
import {
  ASK_TOOL_NAMES,
  createAskTools,
} from '../src/host/ask-tools.ts'
import { createMatterEnv } from './matter-support.ts'

function execFor(sessionId?: string): ToolRunContext {
  const agent = sessionId === undefined ? undefined : { id: sessionId, session: { id: sessionId } }
  return { agent, signal: new AbortController().signal } as unknown as ToolRunContext
}

async function expectToolError(promise: Promise<unknown>, code: string, reason?: string): Promise<void> {
  try {
    await promise
    assert.fail(`expected tool failure ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
    if (reason !== undefined) {
      assert.equal((error as { details?: { reason?: string } }).details?.reason, reason)
    }
  }
}

function validateOutput(definition: BotToolDefinition, value: unknown): void {
  const violations = validateJsonSchemaValue(definition.output.schema as never, value as never, 'output')
  assert.deepEqual(violations, [])
}

function bindIssue(env: Awaited<ReturnType<typeof createMatterEnv>>, botId: string, issueId: string): Promise<void> {
  return env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
    linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: env.clock.value,
  } as never)
}

function toolsOf(env: Awaited<ReturnType<typeof createMatterEnv>>): {
  definitions: BotToolDefinition[]
  byName: Map<string, BotToolDefinition>
} {
  const definitions = createAskTools({
    store: env.store,
    matter: env.matter,
    ready: Promise.resolve(env.domain),
    now: () => env.clock.value,
  })
  return { definitions, byName: new Map(definitions.map(definition => [definition.name, definition])) }
}

test('ask tool surface exposes ask_owner, set_state, read_answer with strict parameters', () => {
  assert.deepEqual([...ASK_TOOL_NAMES], ['ask_owner', 'set_state', 'read_answer'])
  const definitions = createAskTools({
    store: {} as never,
    matter: {} as never,
    ready: Promise.resolve({} as never),
    now: () => 1,
  })
  assert.deepEqual(definitions.map(definition => definition.name), [...ASK_TOOL_NAMES])
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  const ask = byName.get('ask_owner')
  assert.ok(ask)
  assert.deepEqual(ask.parameters.required, ['issueId', 'askId', 'question'])
  const askProps = ask.parameters.properties as Record<string, { type?: string; enum?: readonly string[]; items?: unknown }>
  assert.equal(askProps.options?.type, 'array')
  const setState = byName.get('set_state')
  assert.ok(setState)
  assert.deepEqual(setState.parameters.required, ['issueId', 'state'])
  const stateProps = setState.parameters.properties as Record<string, { type?: string; enum?: readonly string[] }>
  assert.deepEqual(stateProps.state?.enum, ['working', 'waiting', 'reviewing'])
  assert.equal((stateProps.state?.enum ?? []).includes('needs_you'), false, 'needs_you is only written by ask_owner')
  const read = byName.get('read_answer')
  assert.ok(read)
  assert.deepEqual(read.parameters.required, ['issueId', 'askId'])
  for (const definition of definitions) {
    assert.ok(definition.description.length > 0)
  }
})

test('ask_owner validates args, enforces Bot Home ownership, and writes bots/state + bots/ask shapes', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    await env.seedBot('bot_2', { name: 'linmo' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Release checklist', 'todo')
    const other = fake.createIssueDirect('Other issue', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await bindIssue(env, 'bot_2', other.id)
    const { byName } = toolsOf(env)
    const askOwner = byName.get('ask_owner')
    assert.ok(askOwner)
    const home = execFor('session-home-bot_1')
    const call = async (args: unknown, exec: ToolRunContext = home): Promise<any> => {
      const value = await askOwner.execute(args, exec)
      validateOutput(askOwner, value)
      return value
    }

    // Context and Bot Home checks.
    await expectToolError(call({ issueId: issue.id, askId: 'a-1', question: 'Ship?' }, execFor()), 'TOOL_CONTEXT_UNAVAILABLE')
    await expectToolError(call({ issueId: issue.id, askId: 'a-1', question: 'Ship?' }, execFor('not-a-home')), 'bots/forbidden', 'not-a-bot-session')

    // Argument validation.
    const tooLongQuestion = 'x'.repeat(141)
    await expectToolError(call({ issueId: issue.id, askId: 'a-1', question: tooLongQuestion }), 'INVALID_ARGS')
    await expectToolError(call({ issueId: issue.id, askId: 'a-1', question: '' }), 'INVALID_ARGS')
    await expectToolError(call({ issueId: issue.id, askId: 'a-1', question: 'Ship?', extra: 1 }), 'INVALID_ARGS')
    await expectToolError(call({
      issueId: issue.id, askId: 'a-1', question: 'Ship?',
      options: [{ key: 'a', label: '1' }, { key: 'b', label: '2' }, { key: 'c', label: '3' }, { key: 'd', label: '4' }, { key: 'e', label: '5' }],
    }), 'INVALID_ARGS')
    await expectToolError(call({
      issueId: issue.id, askId: 'a-1', question: 'Ship?',
      options: [{ key: 'a', label: '1' }, { key: 'a', label: '2' }],
    }), 'INVALID_ARGS')
    await expectToolError(call({
      issueId: issue.id, askId: 'a-1', question: 'Ship?',
      options: [{ key: 'a', label: '1' }], recommendedKey: 'missing',
    }), 'INVALID_ARGS')
    await expectToolError(call({
      issueId: issue.id, askId: 'a-1', question: 'Ship?',
      options: [{ key: 'k'.repeat(33), label: '1' }],
    }), 'INVALID_ARGS')
    await expectToolError(call({
      issueId: issue.id, askId: 'a-1', question: 'Ship?',
      options: [{ key: 'a', label: 'l'.repeat(21) }],
    }), 'INVALID_ARGS')

    // Ownership: an issue bound to another Bot is refused.
    await expectToolError(call({ issueId: other.id, askId: 'a-1', question: 'Ship?' }), 'bots/forbidden', 'issue-not-bound')

    // Happy path: state row + ask row with the exact frozen payload shapes.
    const at = env.clock.value
    const result = await call({
      issueId: issue.id,
      askId: 'a-1',
      question: '周四还是周五发版？',
      options: [{ key: 'thu', label: '周四' }, { key: 'fri', label: '周五' }],
      recommendedKey: 'thu',
      multi: false,
      askFreeText: true,
    })
    assert.deepEqual(result, { askId: 'a-1', issueId: issue.id, state: 'needs_you' })
    const rows = fake.timelineRows.filter(row => row.issueId === issue.id)
    assert.equal(rows.length, 2)
    const stateRow = rows.find(row => row.item.eventType === 'bots/state')
    assert.ok(stateRow)
    assert.equal(stateRow.payload.state, 'needs_you')
    assert.equal(stateRow.payload.by, 'bot_1')
    assert.equal(stateRow.payload.since, at)
    assert.equal(stateRow.item.actorId, 'dsh:session-home-bot_1')
    const askRow = rows.find(row => row.item.eventType === 'bots/ask')
    assert.ok(askRow)
    assert.equal(askRow.uid, `bots:ask:a-1:${at}:1`)
    assert.deepEqual(askRow.payload, {
      askId: 'a-1',
      question: '周四还是周五发版？',
      options: [{ key: 'thu', label: '周四' }, { key: 'fri', label: '周五' }],
      recommendedKey: 'thu',
      multi: false,
      askFreeText: true,
      askedBy: 'vela',
      askedAt: at,
    })
  } finally {
    await env.dispose()
  }
})

test('set_state writes only working/waiting/reviewing and refuses unbound issues', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('State target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    const { byName } = toolsOf(env)
    const setState = byName.get('set_state')
    assert.ok(setState)
    const home = execFor('session-home-bot_1')
    const call = async (args: unknown, exec: ToolRunContext = home): Promise<any> => {
      const value = await setState.execute(args, exec)
      validateOutput(setState, value)
      return value
    }

    await expectToolError(call({ issueId: issue.id, state: 'needs_you' }), 'INVALID_ARGS')
    await expectToolError(call({ issueId: issue.id, state: 'bogus' }), 'INVALID_ARGS')
    await expectToolError(call({ issueId: 'ISS-unknown', state: 'working' }), 'bots/forbidden', 'issue-not-bound')
    await expectToolError(call({ issueId: issue.id, state: 'working' }, execFor('not-a-home')), 'bots/forbidden', 'not-a-bot-session')

    env.clock.value += 5
    const result = await call({ issueId: issue.id, state: 'waiting' })
    assert.deepEqual(result, { issueId: issue.id, state: 'waiting' })
    const rows = fake.timelineRows.filter(row => row.issueId === issue.id)
    assert.equal(rows.length, 1)
    const row = rows[0]
    assert.ok(row)
    assert.equal(row.item.eventType, 'bots/state')
    assert.equal(row.item.actorId, 'dsh:session-home-bot_1')
    assert.deepEqual(row.payload, { state: 'waiting', by: 'bot_1', since: env.clock.value })
  } finally {
    await env.dispose()
  }
})

test('read_answer returns the bots/answer after the latest ask for one askId', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Answer target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    const { byName } = toolsOf(env)
    const askOwner = byName.get('ask_owner')
    const read = byName.get('read_answer')
    assert.ok(askOwner && read)
    const home = execFor('session-home-bot_1')
    const callRead = async (args: unknown): Promise<any> => {
      const value = await read.execute(args, home)
      validateOutput(read, value)
      return value
    }

    await read.execute({ issueId: issue.id, askId: 'a-1' }, execFor('not-a-home')).then(
      () => assert.fail('expected forbidden'),
      (error: unknown) => assert.equal((error as { code?: unknown }).code, 'bots/forbidden'),
    )
    await expectToolError(read.execute({ issueId: issue.id }, home), 'INVALID_ARGS')
    assert.deepEqual(await callRead({ issueId: issue.id, askId: 'a-1' }), { answered: false })

    await askOwner.execute({ issueId: issue.id, askId: 'a-1', question: 'Ship?', options: [{ key: 'yes', label: 'Yes' }] }, home)
    assert.deepEqual(await callRead({ issueId: issue.id, askId: 'a-1' }), { answered: false })

    const answered = await env.matter.answerAsk({
      requestId: 'ans-1', issueId: issue.id, askId: 'a-1', choices: ['yes'], text: 'go',
    })
    assert.equal(answered.ok, true)
    const back = await callRead({ issueId: issue.id, askId: 'a-1' })
    assert.equal(back.answered, true)
    assert.deepEqual(back.choices, ['yes'])
    assert.equal(back.text, 'go')
    assert.equal(typeof back.at, 'number')

    // A different askId is independent.
    await askOwner.execute({ issueId: issue.id, askId: 'a-2', question: 'Next?' }, home)
    assert.deepEqual(await callRead({ issueId: issue.id, askId: 'a-2' }), { answered: false })
    assert.equal((await callRead({ issueId: issue.id, askId: 'a-1' })).answered, true)

    // Reusing the same askId after an answer starts a new ask occurrence: a
    // second bots/ask row with a fresh uid/requestId, and read_answer sees the
    // answer that follows the new ask rather than the old one.
    env.clock.value += 100
    const firstAskRows = fake.timelineRows.filter(row => row.issueId === issue.id && row.item.eventType === 'bots/ask' && row.payload.askId === 'a-1')
    assert.equal(firstAskRows.length, 1)
    await askOwner.execute({ issueId: issue.id, askId: 'a-1', question: 'Ship v2?', options: [{ key: 'yes', label: 'Yes' }] }, home)
    const askRows = fake.timelineRows.filter(row => row.issueId === issue.id && row.item.eventType === 'bots/ask' && row.payload.askId === 'a-1')
    assert.equal(askRows.length, 2)
    assert.equal(askRows[0]?.uid, firstAskRows[0]?.uid)
    assert.notEqual(askRows[1]?.uid, askRows[0]?.uid)
    assert.equal(askRows[1]?.payload.question, 'Ship v2?')
    // The old answer belongs before the new ask and no longer counts.
    assert.deepEqual(await callRead({ issueId: issue.id, askId: 'a-1' }), { answered: false })
    const answeredAgain = await env.matter.answerAsk({
      requestId: 'ans-2', issueId: issue.id, askId: 'a-1', choices: ['yes'], text: 'v2 go',
    })
    assert.equal(answeredAgain.ok, true)
    const backAgain = await callRead({ issueId: issue.id, askId: 'a-1' })
    assert.equal(backAgain.answered, true)
    assert.deepEqual(backAgain.choices, ['yes'])
    assert.equal(backAgain.text, 'v2 go')

    // A different issue is refused rather than reading cross-issue activity.
    const other = fake.createIssueDirect('Other', 'todo')
    await expectToolError(read.execute({ issueId: other.id, askId: 'a-1' }, home), 'bots/forbidden', 'issue-not-bound')
  } finally {
    await env.dispose()
  }
})

test('ask tools fail loudly when Matter is unconfigured instead of succeeding silently', async () => {
  const env = await createMatterEnv({ fake: false })
  try {
    await env.seedBot('bot_1')
    await bindIssue(env, 'bot_1', 'ISS-1')
    const { byName } = toolsOf(env)
    const home = execFor('session-home-bot_1')
    await expectToolError(
      byName.get('ask_owner')!.execute({ issueId: 'ISS-1', askId: 'a-1', question: 'Ship?' }, home),
      'bots/not-ready',
    )
    await expectToolError(
      byName.get('set_state')!.execute({ issueId: 'ISS-1', state: 'working' }, home),
      'bots/not-ready',
    )
    await expectToolError(
      byName.get('read_answer')!.execute({ issueId: 'ISS-1', askId: 'a-1' }, home),
      'bots/not-ready',
    )
  } finally {
    await env.dispose()
  }
})
