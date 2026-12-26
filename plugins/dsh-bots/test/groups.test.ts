import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import {
  GROUP_EXCERPT_AFTER_CHARS,
  GROUP_EXCERPT_BEFORE_CHARS,
  GROUP_MESSAGE_MAX_BYTES,
  GROUP_REQUEST_MAX_RETRIES,
  buildBoundedMentionExcerpt,
  groupCounterStorageKey,
  isQuietGroupReply,
  parseGroupMentions,
} from '../src/host/groups.ts'
import { BotAdminService } from '../src/host/remote.ts'
import type { MatterEventFrame } from '../src/host/matter-client.ts'
import { createGroupEnv, waitUntil, type GroupEnv } from './group-support.ts'

const OPTIONAL_ABSENT = { isAvailable: () => false } as const

async function expectError(promise: Promise<unknown>, code: string, details?: Record<string, unknown>): Promise<unknown> {
  try {
    await promise
    assert.fail(`expected failure ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
    if (details !== undefined) {
      const actual = (error as { details?: Record<string, unknown> }).details ?? {}
      for (const [key, value] of Object.entries(details)) assert.equal(actual[key], value, `details.${key}`)
    }
    return error
  }
}

function messageText(message: unknown): string {
  const content = (message as { readonly content?: readonly { readonly text?: string }[] }).content ?? []
  return content.map(block => block.text ?? '').join('')
}

function outboxFor(env: GroupEnv, botId: string, kind?: string): readonly GroupWaveRow[] {
  return env.outbox().filter(row => row.botId === botId && (kind === undefined || row.kind === kind)) as unknown as GroupWaveRow[]
}

interface GroupWaveRow {
  readonly botId: string
  readonly kind: string
  readonly state: string
  readonly idempotencyKey: string
  readonly digestItem: {
    readonly kind: string
    readonly fact: string
    readonly requiredAction: string
    readonly groupContext?: {
      readonly roomId: string
      readonly messageId?: string
      readonly mention?: string
      readonly excerpt?: string
      readonly excerptBeforeChars?: number
      readonly excerptAfterChars?: number
      readonly chainId?: string
      readonly depth?: number
    }
  }
  readonly followUps?: string
  readonly messageId?: string
}

async function setupRoom(env: GroupEnv, options: {
  readonly memberIds?: readonly string[]
  readonly settings?: { readonly replyMode?: 'mentions' | 'all'; readonly maxRequestDepth?: number; readonly chainBudgets?: { readonly maxTokens?: number; readonly maxToolCalls?: number; readonly maxCostMicros?: number } }
  readonly channelId?: string
  readonly name?: string
} = {}): Promise<{ readonly roomId: string; readonly memberIds: readonly string[] }> {
  const memberIds = options.memberIds ?? ['bot_a', 'bot_b']
  const room = await env.groups.createRoom({
    name: options.name ?? 'Planning',
    memberBotIds: memberIds,
    ...(options.channelId === undefined ? {} : { channelId: options.channelId }),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
  })
  return { roomId: room.roomId, memberIds }
}

test('group mention parser, bounded excerpt, and quiet marker follow §16.9 guardrails', () => {
  const members = [
    { id: 'bot_alice', name: 'Alice' },
    { id: 'bot_bob', name: 'Bob' },
    { id: 'bot_x', name: 'Same' },
    { id: 'bot_y', name: 'Same' },
  ]
  const parsed = parseGroupMentions('Hi @Alice, ask @bot_bob and @Same and @Nobody', members)
  assert.deepEqual(parsed.mentionedBotIds, ['bot_alice', 'bot_bob'])
  assert.deepEqual(parsed.ambiguous.map(entry => entry.token), ['@Same'])
  assert.deepEqual(parsed.ambiguous[0]?.candidateBotIds, ['bot_x', 'bot_y'])
  assert.ok(parsed.unknown.includes('@Nobody'))
  assert.equal(parsed.positions.get('bot_alice'), 3)
  const explicit = parseGroupMentions('no text mention', members, ['@Bob', 'bot_alice'])
  assert.deepEqual(new Set(explicit.mentionedBotIds), new Set(['bot_bob', 'bot_alice']))
  const ambiguousExplicit = parseGroupMentions('', members, ['Same'])
  assert.deepEqual(ambiguousExplicit.explicitAmbiguous.map(entry => entry.token), ['Same'])
  assert.equal(ambiguousExplicit.mentionedBotIds.length, 0)

  const mention = '@Bob'
  const text = `${'P'.repeat(1200)} ${mention} ${'A'.repeat(3500)}`
  const excerpt = buildBoundedMentionExcerpt(text, mention)
  assert.equal(excerpt.beforeChars, GROUP_EXCERPT_BEFORE_CHARS)
  assert.equal(excerpt.afterChars, GROUP_EXCERPT_AFTER_CHARS)
  assert.equal(excerpt.truncatedBefore, true)
  assert.equal(excerpt.truncatedAfter, true)
  assert.equal(excerpt.excerpt.includes(mention), true)
  assert.ok(Array.from(excerpt.excerpt).length <= GROUP_EXCERPT_BEFORE_CHARS + GROUP_EXCERPT_AFTER_CHARS)

  assert.equal(isQuietGroupReply('NO_REPLY'), true)
  assert.equal(isQuietGroupReply('  NO_REPLY\n'), true)
  assert.equal(isQuietGroupReply('**NO_REPLY**'), true)
  assert.equal(isQuietGroupReply('NO_REPLY!'), false)
  assert.equal(isQuietGroupReply('regular report'), false)
  assert.notEqual(groupCounterStorageKey('room:room_1'), 'room:room_1')
  assert.equal(/^[a-zA-Z0-9_-]+$/.test(groupCounterStorageKey('room:room_1')), true)
  assert.equal(groupCounterStorageKey('activity'), 'activity')
})

test('rooms validate members/settings/channel, default to mentions/max depth 4, and update with optimistic rev', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    await expectError(env.groups.createRoom({ name: '', memberBotIds: ['bot_a'] }), 'bots/invalid')
    await expectError(env.groups.createRoom({ name: 'Missing', memberBotIds: ['bot_missing'] }), 'bots/invalid', { field: 'memberBotIds' })
    await expectError(env.groups.createRoom({ name: 'Bad channel', memberBotIds: ['bot_a'], channelId: 'nope' }), 'bots/invalid', { field: 'channelId' })
    const room = await env.groups.createRoom({
      name: 'Planning',
      memberBotIds: ['bot_a', 'bot_b', 'bot_a'],
      channelId: 'CHN-7',
      settings: { replyMode: 'mentions' },
    })
    assert.match(room.roomId, /^room_/)
    assert.deepEqual(room.memberBotIds, ['bot_a', 'bot_b'])
    assert.equal(room.channelId, 'CHN-7')
    assert.deepEqual(room.settings, { replyMode: 'mentions', maxRequestDepth: 4 })
    assert.equal(room.rev, 1)
    assert.equal(room.createdBy, 'owner')
    assert.equal((await env.groups.listRooms()).length, 1)
    assert.equal((await env.groups.getRoom(room.roomId)).name, 'Planning')
    await expectError(env.groups.getRoom('room_missing'), 'bots/not-found', { roomId: 'room_missing' })

    const updated = await env.groups.updateRoom({
      roomId: room.roomId,
      expectedRev: 1,
      patch: {
        name: 'Release',
        channelId: null,
        settings: { replyMode: 'all', maxRequestDepth: 2, chainBudgets: { maxTokens: 1000, maxToolCalls: 4, maxCostMicros: 50_000 } },
      },
    })
    assert.equal(updated.name, 'Release')
    assert.equal(updated.rev, 2)
    assert.equal(updated.channelId, undefined)
    assert.deepEqual(updated.settings, {
      replyMode: 'all',
      maxRequestDepth: 2,
      chainBudgets: { maxTokens: 1000, maxToolCalls: 4, maxCostMicros: 50_000 },
    })
    await expectError(
      env.groups.updateRoom({ roomId: room.roomId, expectedRev: 1, patch: { name: 'Stale' } }),
      'bots/conflict',
      { rev: 2, entity: 'group_room', roomId: room.roomId },
    )
  } finally {
    await env.dispose()
  }
})

test('room seq is monotonic per room via counters, independent between rooms, and text over 8 KiB is rejected', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a')
    await env.seedBot('bot_b')
    const first = await setupRoom(env, { memberIds: ['bot_a'], name: 'One' })
    const second = await setupRoom(env, { memberIds: ['bot_b'], name: 'Two' })
    assert.notEqual(first.roomId, second.roomId)
    const sent = await env.groups.sendMessage({
      roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: 'one',
    })
    assert.equal(sent.message?.seq, 1)
    const secondInFirst = await env.groups.sendMessage({
      roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: 'two',
    })
    assert.equal(secondInFirst.message?.seq, 2)
    const thirdInFirst = await env.groups.sendMessage({
      roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: 'three',
    })
    assert.equal(thirdInFirst.message?.seq, 3)
    const inSecond = await env.groups.sendMessage({
      roomId: second.roomId, author: { kind: 'owner', id: 'owner' }, text: 'first in room two',
    })
    assert.equal(inSecond.message?.seq, 1)
    const counterKey = groupCounterStorageKey(`room:${first.roomId}`)
    const counter = env.domain.table('counters').get(counterKey)
    assert.deepEqual(counter, { name: `room:${first.roomId}`, value: 3, updatedAt: env.clock.value })

    const maxText = 'x'.repeat(GROUP_MESSAGE_MAX_BYTES)
    const accepted = await env.groups.sendMessage({
      roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: maxText,
    })
    assert.equal(accepted.message?.seq, 4)
    await expectError(
      env.groups.sendMessage({ roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: `${maxText}x` }),
      'bots/invalid',
      { field: 'text', reason: 'text-too-large' },
    )
    await expectError(
      env.groups.sendMessage({ roomId: first.roomId, author: { kind: 'owner', id: 'owner' }, text: '中'.repeat(3000) }),
      'bots/invalid',
      { field: 'text', reason: 'text-too-large' },
    )
  } finally {
    await env.dispose()
  }
})

test('mention resolution triggers only addressed members; replyMode all triggers everyone; ambiguous names never trigger', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    await env.seedBot('bot_c', { name: 'Carol' })
    await env.seedBot('bot_d', { name: 'Same' })
    await env.seedBot('bot_e', { name: 'Same' })
    await env.seedBot('bot_outsider', { name: 'Outsider' })
    const { roomId } = await setupRoom(env, {
      memberIds: ['bot_a', 'bot_b', 'bot_c', 'bot_d', 'bot_e'],
      settings: { replyMode: 'mentions' },
    })
    const byName = await env.groups.sendMessage({
      roomId, author: { kind: 'bot', id: 'bot_a' }, text: '@Bob please check @Carol later',
    })
    assert.deepEqual(byName.message?.mentions, ['bot_b', 'bot_c'])
    assert.deepEqual(byName.deliveredTo, [])
    assert.deepEqual(outboxFor(env, 'bot_b').map(row => row.kind), ['group-mention'])
    assert.deepEqual(outboxFor(env, 'bot_c').map(row => row.kind), ['group-mention'])
    assert.equal(outboxFor(env, 'bot_a').length, 0)
    assert.equal(outboxFor(env, 'bot_d').length, 0)
    assert.equal(outboxFor(env, 'bot_e').length, 0)

    await env.wake.tick()
    const deliveredB = env.delivered.filter(entry => entry.sessionId === 'session-home-bot_b')
    const deliveredC = env.delivered.filter(entry => entry.sessionId === 'session-home-bot_c')
    assert.equal(deliveredB.length, 1)
    assert.equal(deliveredC.length, 1)
    assert.equal(env.delivered.some(entry => entry.sessionId === 'session-home-bot_d'), false)
    assert.equal(env.delivered.some(entry => entry.sessionId === 'session-home-bot_a'), false)
    assert.ok(messageText(deliveredB[0]?.message).includes('@Bob please check'))
    const listAfterDelivery = await env.groups.listMessages({ roomId })
    assert.deepEqual(listAfterDelivery[0]?.deliveredTo.map(item => item.botId), ['bot_b', 'bot_c'])
    assert.equal(listAfterDelivery[0]?.deliveredTo.every(item => typeof item.messageId === 'string'), true)

    const outboxBeforeAmbiguous = env.outbox().length
    const ambiguous = await env.groups.sendMessage({
      roomId, author: { kind: 'bot', id: 'bot_a' }, text: '@Same this name matches two members',
    })
    assert.deepEqual(ambiguous.ambiguousMentions, ['@Same'])
    assert.deepEqual(ambiguous.message?.mentions, [])
    assert.equal(env.outbox().length, outboxBeforeAmbiguous)
    await expectError(
      env.groups.sendMessage({ roomId, author: { kind: 'bot', id: 'bot_a' }, text: 'plain', mentions: ['@Same'] }),
      'bots/invalid',
      { field: 'mentions', reason: 'ambiguous-mention' },
    )
    await expectError(
      env.groups.sendMessage({ roomId, author: { kind: 'bot', id: 'bot_a' }, text: 'plain', mentions: ['bot_outsider'] }),
      'bots/forbidden',
      { reason: 'mention-not-member' },
    )

    const allRoom = await env.groups.createRoom({
      name: 'Broadcast', memberBotIds: ['bot_a', 'bot_b', 'bot_c'], settings: { replyMode: 'all' },
    })
    const broadcast = await env.groups.sendMessage({
      roomId: allRoom.roomId, author: { kind: 'bot', id: 'bot_a' }, text: 'status update without names',
    })
    assert.deepEqual(new Set(broadcast.message?.mentions), new Set([]))
    assert.equal(outboxFor(env, 'bot_b').length, 2)
    assert.equal(outboxFor(env, 'bot_c').length, 2)
    assert.equal(env.outbox().filter(row => row.botId === 'bot_a' && row.digestItem.groupContext?.roomId === allRoom.roomId).length, 0)
  } finally {
    await env.dispose()
  }
})

test('group messages enter member sessions through the outbox digest with bounded excerpt, deliveredTo, and steer only when requested and running', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    const { roomId } = await setupRoom(env, { memberIds: ['bot_a', 'bot_b'] })
    await env.groups.sendMessage({ roomId, author: { kind: 'owner', id: 'owner' }, text: 'SECRET_OTHER_MESSAGE', mentions: [] })
    await env.wake.tick()
    env.delivered.length = 0
    // Clear delivered state while keeping history row; next message is the target.
    const text = `${'P'.repeat(300)} @Bob ${'A'.repeat(500)}`
    const sent = await env.groups.sendMessage({
      roomId, author: { kind: 'bot', id: 'bot_a' }, text,
    })
    assert.equal(sent.effectiveFollowUps, 'queue')
    const rowB = outboxFor(env, 'bot_b')[0] as GroupWaveRow | undefined
    assert.ok(rowB)
    assert.equal(rowB.followUps, 'queue')
    assert.equal(rowB.digestItem.groupContext?.roomId, roomId)
    const excerpt = rowB.digestItem.groupContext?.excerpt ?? ''
    assert.ok(excerpt.includes('@Bob'))
    assert.ok(excerpt.includes('A'.repeat(100)))
    assert.ok(excerpt.startsWith('P'.repeat(100)))
    assert.ok((rowB.digestItem.groupContext?.excerptBeforeChars ?? 0) <= GROUP_EXCERPT_BEFORE_CHARS)
    assert.ok((rowB.digestItem.groupContext?.excerptAfterChars ?? 0) <= GROUP_EXCERPT_AFTER_CHARS)
    await env.wake.tick()
    assert.equal(env.delivered.length, 1)
    const delivered = env.delivered[0]
    assert.ok(delivered)
    assert.equal(delivered.sessionId, 'session-home-bot_b')
    assert.equal(delivered.mode, 'followup')
    const rendered = messageText(delivered.message)
    assert.ok(rendered.includes('group-mention'))
    assert.ok(rendered.includes('@Bob'))
    assert.ok(rendered.includes(rowB.idempotencyKey))
    assert.equal(rendered.includes('SECRET_OTHER_MESSAGE'), false)
    assert.ok((delivered.message as { source?: { kind?: string } }).source?.kind === 'dsh-bots-wake')
    const listed = await env.groups.listMessages({ roomId })
    const target = listed.at(-1)
    assert.deepEqual(target?.deliveredTo.map(item => item.botId), ['bot_b'])
    assert.equal(typeof target?.deliveredTo[0]?.messageId, 'string')

    // steer requested but target is not running -> downgraded to queue/followup.
    env.delivered.length = 0
    const steerDowngraded = await env.groups.sendMessage({
      roomId, author: { kind: 'owner', id: 'owner' }, text: 'plain queue default', followUps: 'steer', mentions: ['bot_b'],
    })
    assert.equal(steerDowngraded.effectiveFollowUps, 'queue')
    await env.wake.tick()
    assert.equal(env.delivered[0]?.mode, 'followup')

    // steer requested while target runs -> effective steer and native steer delivery.
    env.delivered.length = 0
    const agentB = env.agents.get('session-home-bot_b')
    assert.ok(agentB)
    agentB.status = 'running'
    const steerUsed = await env.groups.sendMessage({
      roomId, author: { kind: 'owner', id: 'owner' }, text: 'urgent steer', followUps: 'steer', mentions: ['bot_b'],
    })
    assert.equal(steerUsed.effectiveFollowUps, 'steer')
    const steerOutbox = outboxFor(env, 'bot_b').at(-1) as GroupWaveRow | undefined
    assert.equal(steerOutbox?.followUps, 'steer')
    await env.wake.tick()
    assert.equal(env.delivered.length, 1)
    assert.equal(env.delivered[0]?.mode, 'steer')
  } finally {
    await env.dispose()
  }
})

test('request state machine: sent/done/idempotency, timeout->unknown without auto retry, bounded retries and failure traces', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    await env.seedBot('bot_c', { name: 'Carol' })
    const { roomId } = await setupRoom(env, { memberIds: ['bot_a', 'bot_b', 'bot_c'], settings: { maxRequestDepth: 8 } })
    const asked = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'Can you verify?', requestId: 'req_ask_1', kind: 'peer',
    })
    assert.equal(asked.state, 'sent')
    assert.equal(asked.kind, 'peer')
    assert.equal(asked.depth, 1)
    assert.equal(asked.chainId, 'req_ask_1')
    assert.equal(asked.retries, 0)
    assert.equal(typeof asked.messageId, 'string')
    const messagesBefore = (await env.groups.listMessages({ roomId })).length
    const outboxBefore = env.outbox().length
    const replay = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'Can you verify?', requestId: 'req_ask_1', kind: 'peer',
    })
    assert.deepEqual(replay, asked)
    assert.equal((await env.groups.listMessages({ roomId })).length, messagesBefore)
    assert.equal(env.outbox().length, outboxBefore)
    await expectError(env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'different', requestId: 'req_ask_1', kind: 'peer',
    }), 'bots/conflict', { entity: 'group_request', requestId: 'req_ask_1' })

    await env.wake.tick()
    const deliveredB = env.delivered.filter(entry => entry.sessionId === 'session-home-bot_b')
    assert.equal(deliveredB.length, 1)
    assert.ok(messageText(deliveredB[0]?.message).includes('Can you verify?'))
    await expectError(env.groups.acknowledgeRequest('req_ask_1', { byBotId: 'bot_c' }), 'bots/forbidden', { reason: 'not-request-target' })
    const done = await env.groups.acknowledgeRequest('req_ask_1', { byBotId: 'bot_b', result: 'verified' })
    assert.equal(done.state, 'done')
    const doneReplay = await env.groups.acknowledgeRequest('req_ask_1', { byBotId: 'bot_b' })
    assert.equal(doneReplay.state, 'done')
    assert.deepEqual(await env.groups.listRequests({ state: 'done' }), [doneReplay])

    // Timed-out sending -> unknown with no automatic retry.
    const now = env.clock.value
    await env.domain.table('group_requests').put('req_timeout', {
      requestId: 'req_timeout', roomId, fromBotId: 'bot_a', toBotId: 'bot_c', kind: 'handoff',
      state: 'sending', depth: 1, chainId: 'req_timeout', retries: 0, createdAt: now - 40_000, updatedAt: now - 40_000, rev: 1,
    } as never)
    const outboxBeforeSweep = env.outbox().length
    assert.equal(await env.groups.sweepStaleRequests(now), 1)
    const swept = await env.domain.table('group_requests').get('req_timeout') as unknown as Record<string, unknown>
    assert.equal(swept.state, 'unknown')
    assert.equal(swept.lastError, 'send-timeout')
    assert.equal(env.outbox().length, outboxBeforeSweep, 'unknown is never auto-retried')
    const trace = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(trace.some(row => row.requestId === 'req_timeout' && String(row.summary).includes('unknown')))

    // Failed/unknown explicit retries are capped at 3 and traced.
    const originalEnqueue = env.wake.enqueue.bind(env.wake)
    env.wake.enqueue = (async () => { throw Object.assign(new Error('network down'), { code: 'timeout' }) }) as never
    const firstFailure = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'retry-limited ask', requestId: 'req_retry', kind: 'peer',
    })
    assert.equal(firstFailure.state, 'unknown')
    assert.equal(firstFailure.lastError, 'timeout')
    assert.equal(firstFailure.retries, 0)
    for (let attempt = 1; attempt <= GROUP_REQUEST_MAX_RETRIES; attempt += 1) {
      const retried = await env.groups.requestBot({
        roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'retry-limited ask', requestId: 'req_retry', kind: 'peer',
      })
      assert.equal(retried.state, 'unknown')
      assert.equal(retried.retries, attempt)
    }
    await expectError(env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'retry-limited ask', requestId: 'req_retry', kind: 'peer',
    }), 'bots/limit-exceeded', { reason: 'retry-limit-exceeded', requestId: 'req_retry' })
    assert.ok([...env.domain.table('activity_events').entries()].some(([, row]) => row.requestId === 'req_retry' && String(row.summary).includes('retry limit 3 exceeded')))
    env.wake.enqueue = originalEnqueue

    // Permanent enqueue failure -> failed.
    env.wake.enqueue = (async () => { throw Object.assign(new Error('forbidden'), { retryable: false, code: 'custom' }) }) as never
    const failed = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'permanent fail', requestId: 'req_failed', kind: 'peer',
    })
    assert.equal(failed.state, 'failed')
    assert.equal(failed.lastError, 'custom')
    env.wake.enqueue = originalEnqueue
  } finally {
    await env.dispose()
  }
})

test('request depth increments along a chain and exceeding maxRequestDepth is rejected with an audit trace', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'A' })
    await env.seedBot('bot_b', { name: 'B' })
    await env.seedBot('bot_c', { name: 'C' })
    await env.seedBot('bot_d', { name: 'D' })
    const { roomId } = await setupRoom(env, {
      memberIds: ['bot_a', 'bot_b', 'bot_c', 'bot_d'],
      settings: { maxRequestDepth: 2 },
    })
    const first = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'depth one', requestId: 'req_d1', kind: 'handoff',
    })
    assert.equal(first.depth, 1)
    assert.equal(first.chainId, 'req_d1')
    const second = await env.groups.requestBot({
      roomId, fromBotId: 'bot_b', toBotId: 'bot_c', text: 'depth two', requestId: 'req_d2', kind: 'handoff',
    })
    assert.equal(second.depth, 2)
    assert.equal(second.chainId, 'req_d1')
    const messagesBefore = (await env.groups.listMessages({ roomId })).length
    const error = await expectError(env.groups.requestBot({
      roomId, fromBotId: 'bot_c', toBotId: 'bot_d', text: 'depth three', requestId: 'req_d3', kind: 'handoff',
    }), 'bots/limit-exceeded', { reason: 'max-request-depth', chainId: 'req_d1' }) as { details?: Record<string, unknown> }
    assert.equal(error.details?.depth, 3)
    assert.equal((await env.groups.listMessages({ roomId })).length, messagesBefore)
    assert.equal(await env.domain.table('group_requests').get('req_d3'), undefined)
    const rejectedEvents = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(rejectedEvents.some(row => row.requestId === 'req_d3' && row.kind === 'activity/note' && String(row.summary).includes('depth 3 exceeds maxRequestDepth 2')))
    assert.ok(env.metrics.get('group_requests_rejected', { reason: 'max-request-depth' }) > 0)
  } finally {
    await env.dispose()
  }
})

test('chain budgets reject by chainId across tokens/tool calls/cost and record usage rows', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'A' })
    await env.seedBot('bot_b', { name: 'B' })
    await env.seedBot('bot_c', { name: 'C' })
    const { roomId } = await setupRoom(env, {
      memberIds: ['bot_a', 'bot_b', 'bot_c'],
      settings: { maxRequestDepth: 8, chainBudgets: { maxTokens: 100, maxToolCalls: 1, maxCostMicros: 500 } },
    })
    const first = await env.groups.requestBot({
      roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'first chain step', requestId: 'req_chain_tc', kind: 'peer',
    })
    assert.equal(first.state, 'sent')
    const usage = await env.activity.listUsage({ chainId: 'req_chain_tc' })
    assert.equal(usage.length, 1)
    assert.equal(usage[0]?.chainId, 'req_chain_tc')
    assert.equal(usage[0]?.roomId, roomId)
    assert.equal(usage[0]?.toolCalls, 1)
    const rejectedToolCalls = await expectError(env.groups.requestBot({
      roomId, fromBotId: 'bot_b', toBotId: 'bot_c', text: 'second step', requestId: 'req_chain_tc2', kind: 'peer',
    }), 'bots/limit-exceeded', { reason: 'chain-budget-exceeded', chainId: 'req_chain_tc' }) as { details?: Record<string, unknown> }
    assert.equal(rejectedToolCalls.details?.requestId, 'req_chain_tc2')

    const tokenRoom = await env.groups.createRoom({
      name: 'Token budget', memberBotIds: ['bot_a', 'bot_b', 'bot_c'], settings: { maxRequestDepth: 8, chainBudgets: { maxTokens: 10 } },
    })
    const tokenFirst = await env.groups.requestBot({
      roomId: tokenRoom.roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'start token chain', requestId: 'req_chain_tok', kind: 'peer',
    })
    assert.equal(tokenFirst.state, 'sent')
    await env.groups.recordChainUsage({ botId: 'bot_a', chainId: 'req_chain_tok', roomId: tokenRoom.roomId, input: 11 })
    await expectError(env.groups.requestBot({
      roomId: tokenRoom.roomId, fromBotId: 'bot_b', toBotId: 'bot_c', text: 'over tokens', requestId: 'req_chain_tok2', kind: 'peer',
    }), 'bots/limit-exceeded', { reason: 'chain-budget-exceeded', chainId: 'req_chain_tok' })

    const costRoom = await env.groups.createRoom({
      name: 'Cost budget', memberBotIds: ['bot_a', 'bot_b', 'bot_c'], settings: { maxRequestDepth: 8, chainBudgets: { maxCostMicros: 100 } },
    })
    await env.groups.requestBot({
      roomId: costRoom.roomId, fromBotId: 'bot_a', toBotId: 'bot_b', text: 'start cost chain', requestId: 'req_chain_cost', kind: 'peer',
    })
    await env.groups.recordChainUsage({ botId: 'bot_a', chainId: 'req_chain_cost', roomId: costRoom.roomId, costMicros: 101, currency: 'USD' })
    await expectError(env.groups.requestBot({
      roomId: costRoom.roomId, fromBotId: 'bot_b', toBotId: 'bot_c', text: 'over cost', requestId: 'req_chain_cost2', kind: 'peer',
    }), 'bots/limit-exceeded', { reason: 'chain-budget-exceeded', chainId: 'req_chain_cost' })
    const trace = [...env.domain.table('activity_events').entries()].map(([, row]) => row)
    assert.ok(trace.some(row => row.requestId === 'req_chain_tc2' && String(row.summary).includes('maxToolCalls 1 exceeded')))
    assert.ok(trace.some(row => row.requestId === 'req_chain_tok2' && String(row.summary).includes('maxTokens 10 exceeded')))
    assert.ok(trace.some(row => row.requestId === 'req_chain_cost2' && String(row.summary).includes('maxCostMicros 100 exceeded')))
    assert.equal(await env.domain.table('group_requests').get('req_chain_tc2'), undefined)
  } finally {
    await env.dispose()
  }
})

test('Matter Channel outbound uses stable room requestId, records direction=out links idempotently, and quiet replies never post', async () => {
  const env = await createGroupEnv({ withMatter: true })
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    const { roomId } = await setupRoom(env, { memberIds: ['bot_a', 'bot_b'], channelId: 'CHN-1' })
    const sent = await env.groups.sendMessage({
      roomId, author: { kind: 'owner', id: 'owner', name: 'Owner' }, text: 'hello from room', mentions: ['bot_b'],
    })
    assert.equal(sent.message?.matter?.linked, true)
    assert.equal(sent.message?.matter?.matterChannelId, 'CHN-1')
    assert.equal(typeof sent.message?.matter?.matterMessageId, 'string')
    const messageId = sent.message?.messageId as string
    const seq = sent.message?.seq as number
    const postCalls = env.fake!.mcpCalls.filter(call => call.name === 'matter_channel' && call.args.action === 'post')
    assert.equal(postCalls.length, 1)
    assert.equal(postCalls[0]?.args.requestId, `room:${roomId}:msg:${seq}`)
    assert.equal(postCalls[0]?.args.channelId, 'CHN-1')
    assert.equal(postCalls[0]?.args.bodyMd, 'hello from room')
    assert.equal(env.fake!.channelMessages('CHN-1').length, 1)
    const links = [...env.domain.table('group_matter_links').entries()].map(([, row]) => row as Record<string, unknown>)
    assert.equal(links.length, 1)
    assert.equal(links[0]?.direction, 'out')
    assert.equal(links[0]?.roomMessageId, messageId)
    assert.equal(links[0]?.matterMessageId, sent.message?.matter?.matterMessageId)
    assert.equal(links[0]?.matterChannelId, 'CHN-1')

    const replay = await env.groups.syncOutboundMessage(messageId)
    assert.equal(replay.linked, true)
    assert.equal(env.fake!.mcpCalls.filter(call => call.name === 'matter_channel' && call.args.action === 'post').length, 1)
    assert.equal(env.fake!.channelMessages('CHN-1').length, 1)
    assert.equal([...env.domain.table('group_matter_links').entries()].length, 1)

    const beforeMessages = (await env.groups.listMessages({ roomId })).length
    const quiet = await env.groups.sendMessage({
      roomId, author: { kind: 'bot', id: 'bot_a' }, text: 'NO_REPLY', mentions: ['bot_b'],
    })
    assert.equal(quiet.quiet, true)
    assert.equal(quiet.message, undefined)
    assert.equal((await env.groups.listMessages({ roomId })).length, beforeMessages)
    assert.equal(env.fake!.channelMessages('CHN-1').length, 1, 'quiet reply is never forwarded to Matter')
    assert.equal(env.outbox().filter(row => row.botId === 'bot_b').length, 1, 'quiet reply creates no digest')
  } finally {
    await env.dispose()
  }
})

test('local rooms work normally when Config.matter.baseUrl is empty even with a channel id', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    const { roomId } = await setupRoom(env, { memberIds: ['bot_a', 'bot_b'], channelId: 'CHN-3' })
    const sent = await env.groups.sendMessage({
      roomId, author: { kind: 'owner', id: 'owner' }, text: 'pure local', mentions: ['bot_b'],
    })
    assert.equal(sent.quiet, false)
    assert.equal(sent.message?.seq, 1)
    assert.equal(sent.message?.matter, undefined)
    await env.wake.tick()
    assert.equal(env.delivered.filter(entry => entry.sessionId === 'session-home-bot_b').length, 1)
    assert.equal(env.outbox().every(row => row.state === 'sent'), true)
    assert.equal(env.fake, undefined)
  } finally {
    await env.dispose()
  }
})

test('Matter SSE channel/message feeds room messages via read, dedupes links, keeps Matter and room seq independent, and skips own loopback', async () => {
  const env = await createGroupEnv({ withMatter: true })
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    env.fake!.ensureChannel('CHN-2')
    const { roomId } = await setupRoom(env, { memberIds: ['bot_a', 'bot_b'], channelId: 'CHN-1' })
    env.startEvents()
    await waitUntil(() => env.fake!.connectedSseClients > 0)

    // Advance the Matter channel seq on another channel so Matter seq and room seq must differ.
    env.fake!.humanChannelMessage('CHN-2', 'other channel chatter', 'USR-human')
    const inbound = env.fake!.humanChannelMessage('CHN-1', '@Bob hello from Matter', 'USR-human')
    await waitUntil(async () => (await env.groups.listMessages({ roomId })).length === 1 && outboxFor(env, 'bot_b').some(row => row.digestItem.groupContext?.roomId === roomId))
    const messages = await env.groups.listMessages({ roomId })
    const roomMessage = messages[0]
    assert.ok(roomMessage)
    assert.equal(roomMessage.seq, 1)
    assert.notEqual(roomMessage.seq, inbound.seq, 'Matter seq and room seq are independent')
    assert.equal(roomMessage.text, '@Bob hello from Matter')
    assert.deepEqual(roomMessage.mentions, ['bot_b'])
    assert.equal(roomMessage.author.kind, 'owner')
    assert.equal(roomMessage.author.id, 'USR-human')
    const links = [...env.domain.table('group_matter_links').entries()].map(([, row]) => row as Record<string, unknown>)
    const inLink = links.find(link => link.direction === 'in')
    assert.ok(inLink)
    assert.equal(inLink.roomMessageId, roomMessage.messageId)
    assert.equal(inLink.matterMessageId, inbound.id)
    assert.equal(inLink.matterChannelId, 'CHN-1')
    assert.equal(links.filter(link => link.direction === 'in').length, 1)

    // Duplicate frame for the same Matter messageId is ignored by the link unique check.
    const duplicateFrame: MatterEventFrame = {
      seq: 99,
      type: 'channel/message',
      entityKind: 'message',
      entityId: inbound.id,
      fields: {
        channelId: { to: 'CHN-1' },
        messageId: { to: inbound.id },
        seq: { to: inbound.seq },
        senderId: { to: 'USR-human' },
      },
    }
    await env.groups.handleMatterChannelFrame(duplicateFrame)
    assert.equal((await env.groups.listMessages({ roomId })).length, 1)
    assert.equal([...env.domain.table('group_matter_links').entries()].filter(([, row]) => row.direction === 'in').length, 1)

    await env.wake.tick()
    const deliveredB = env.delivered.filter(entry => entry.sessionId === 'session-home-bot_b')
    assert.equal(deliveredB.length, 1)
    assert.ok(messageText(deliveredB[0]?.message).includes('@Bob hello from Matter'))
    const afterDelivery = await env.groups.listMessages({ roomId })
    assert.equal(afterDelivery[0]?.deliveredTo.some(item => item.botId === 'bot_b'), true)

    // Own outbound message echoes over SSE but must not create a duplicate room message.
    const outboxBefore = env.outbox().length
    const outbound = await env.groups.sendMessage({
      roomId, author: { kind: 'owner', id: 'owner' }, text: 'local reply to channel', mentions: ['bot_b'],
    })
    assert.equal(outbound.message?.matter?.linked, true)
    const ownMatterId = outbound.message?.matter?.matterMessageId as string
    await waitUntil(() => env.fake!.eventsSoFar().some(event => event.type === 'channel/message' && event.entityId === ownMatterId))
    await new Promise<void>(resolve => setTimeout(resolve, 80))
    const afterEcho = await env.groups.listMessages({ roomId })
    assert.equal(afterEcho.length, 2)
    const outLinks = [...env.domain.table('group_matter_links').entries()].filter(([, row]) => row.direction === 'out')
    assert.equal(outLinks.length, 1)
    assert.equal(outLinks[0]?.[1].matterMessageId, ownMatterId)
    assert.equal([...env.domain.table('group_matter_links').entries()].filter(([, row]) => row.direction === 'in' && row.matterMessageId === ownMatterId).length, 0)
    assert.equal(env.outbox().length, outboxBefore + 1, 'loopback does not enqueue another mention')
  } finally {
    await env.dispose()
  }
})

test('dshBots group Remote methods are owner-only, idempotent, and read back room state', async () => {
  const env = await createGroupEnv()
  try {
    await env.seedBot('bot_a', { name: 'Alice' })
    await env.seedBot('bot_b', { name: 'Bob' })
    const service = new BotAdminService(env.ctx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: Config({ botsRoot: env.botsRoot } as BotsConfig) as BotsConfig,
      optionalServices: OPTIONAL_ABSENT,
      activity: env.activity,
      wake: env.wake,
      groups: env.groups,
      mutationQueue: env.queue,
    })
    const created = await service.createGroupRoom({
      requestId: 'remote-room-1', name: 'Remote room', memberBotIds: ['bot_a', 'bot_b'], settings: { replyMode: 'mentions' },
    })
    assert.equal(created.name, 'Remote room')
    const replay = await service.createGroupRoom({
      requestId: 'remote-room-1', name: 'Remote room', memberBotIds: ['bot_a', 'bot_b'], settings: { replyMode: 'mentions' },
    })
    assert.deepEqual(replay, created)
    await expectError(service.createGroupRoom({
      requestId: 'remote-room-1', name: 'Changed', memberBotIds: ['bot_a'],
    }), 'bots/conflict')
    assert.deepEqual((await service.listGroupRooms()).map(room => room.roomId), [created.roomId])
    assert.equal((await service.getGroupRoom(created.roomId)).name, 'Remote room')

    const sent = await service.sendGroupMessage({
      requestId: 'remote-msg-1', roomId: created.roomId, text: 'hello remote @Bob', mentions: ['bot_b'],
    })
    assert.equal(sent.message?.seq, 1)
    const sentReplay = await service.sendGroupMessage({
      requestId: 'remote-msg-1', roomId: created.roomId, text: 'hello remote @Bob', mentions: ['bot_b'],
    })
    assert.deepEqual(sentReplay, sent)
    assert.equal((await service.listGroupMessages({ roomId: created.roomId })).length, 1)

    const updated = await service.updateGroupRoom({
      requestId: 'remote-room-update-1', roomId: created.roomId, expectedRev: 1,
      patch: { name: 'Renamed', settings: { replyMode: 'all' } },
    })
    assert.equal(updated.name, 'Renamed')
    assert.equal(updated.rev, 2)
    await expectError(service.updateGroupRoom({
      requestId: 'remote-room-update-2', roomId: created.roomId, expectedRev: 1, patch: { name: 'Stale' },
    }), 'bots/conflict', { rev: 2, entity: 'group_room', roomId: created.roomId })

    assert.deepEqual(await service.listGroupRequests({ roomId: created.roomId }), [])
    const invocation = {
      request: { namespace: 'dshBots', method: 'listGroupRooms', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    } as unknown as RemoteInvocation
    const nonOwnerCtx = new Context().extend({ invocation })
    const nonOwner = new BotAdminService(nonOwnerCtx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: OPTIONAL_ABSENT,
      groups: env.groups,
    })
    await expectError(nonOwner.listGroupRooms(), 'bots/forbidden', { reason: 'not-owner' })
    await expectError(nonOwner.createGroupRoom({ requestId: 'x', name: 'X', memberBotIds: ['bot_a'] }), 'bots/forbidden', { reason: 'not-owner' })
    await expectError(nonOwner.sendGroupMessage({ requestId: 'y', roomId: created.roomId, text: 'x' }), 'bots/forbidden', { reason: 'not-owner' })
  } finally {
    await env.dispose()
  }
})
