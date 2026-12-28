/**
 * R5 channel mapping tests: `group_rooms` keeps only the room↔Agent Channel
 * mapping plus room policy; `group_messages`/`group_requests`/
 * `group_matter_links`/`counters` are no longer declared or written (#186
 * removed their declarations; legacy directories stay on disk); and a Bot acts
 * as an Agent Channel participant through the Matter MCP channel surface
 * (request/reply/handoff) with one message authority.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { BotsStore } from '../src/host/store.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { BotGroups } from '../src/host/groups.ts'
import { BotAutomations } from '../src/host/automations.ts'
import { BotsMetrics } from '../src/host/metrics.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { HttpMatterChannelClient } from '../src/host/matter-channel-client.ts'
import { createStorageHarness } from './support.ts'
import { FakeMatterServer } from './matter-support.ts'

interface ChannelEnv {
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly groups: BotGroups
  readonly automations: BotAutomations
  readonly store: BotsStore
  readonly config: BotsConfig
  readonly clock: { value: number }
  readonly storageDir: string
  seedBot(id: string): Promise<void>
  dispose(): Promise<void>
}

async function createChannelEnv(): Promise<ChannelEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = { value: 100_000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-channel-links-'))
  const queue = new SerialQueue()
  const config = Config({ botsRoot } as BotsConfig) as BotsConfig
  const metrics = new BotsMetrics()
  const store = new BotsStore(ctx, { ready: Promise.resolve(domain), now: () => clock.value, config, queue })
  await store.ensureInitialized()
  const groups = new BotGroups(ctx, { ready: Promise.resolve(domain), now: () => clock.value, config, queue, store, metrics })
  const automations = new BotAutomations({
    ctx,
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    store,
    wake: {
      enqueue: async (input: { readonly botId: string; readonly idempotencyKey: string; readonly channelId?: string; readonly digestItem: { readonly fact?: string } }) => ({
        outbox: { outboxId: `outbox_${input.idempotencyKey}`, botId: input.botId, kind: 'wake', idempotencyKey: input.idempotencyKey, digestItem: { kind: 'wake', fact: input.digestItem.fact ?? '', requiredAction: '', idempotencyKey: input.idempotencyKey }, state: 'owed', attempts: 0, replayCount: 0, nextAttemptAt: 0, createdAt: 0, updatedAt: 0, rev: 1 } as never,
        created: true,
      }),
    } as never,
    enableCleanupTimer: false,
  })
  return {
    ctx,
    domain,
    groups,
    automations,
    store,
    config,
    clock,
    storageDir: harness.dir,
    async seedBot(id: string): Promise<void> {
      await domain.table('bots').put(id, {
        id,
        hostId: 'local',
        name: `Bot ${id}`,
        folder: id,
        homeDir: join(botsRoot, id),
        agentPreset: 'matter-bot',
        homeSessionState: 'ready',
        homeSessionId: `session-home-${id}`,
        whoCanAsk: [],
        matterMemberId: `USR-${id}`,
        paused: false,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      } as never)
    },
    async dispose(): Promise<void> {
      automations.dispose()
      await harness.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
}

/** #186: the frozen group tables and counters are no longer declared or written. */
function expectFrozenTablesAbsent(domain: DshBotsDomain, storageDir: string): void {
  for (const table of ['group_messages', 'group_requests', 'group_matter_links', 'counters'] as const) {
    assert.throws(() => domain.table(table as never), /declares no table/, `${table} must not be declared`)
    assert.equal(existsSync(join(storageDir, 'dsh_bots', table)), false, `${table} must not be written`)
  }
}

test('channel mapping: listChannelLinks projects room↔channel mapping and policy, and never writes frozen tables', async () => {
  const env = await createChannelEnv()
  try {
    await env.seedBot('bot_a')
    await env.seedBot('bot_b')
    const withChannel = await env.groups.createRoom({
      name: 'Ops room',
      memberBotIds: ['bot_a', 'bot_b'],
      channelId: 'CHN-1',
      settings: { replyMode: 'all', maxRequestDepth: 2 },
    })
    const unmapped = await env.groups.createRoom({ name: 'Local room', memberBotIds: ['bot_a'] })
    assert.equal(withChannel.channelId, 'CHN-1')
    assert.equal(unmapped.channelId, undefined)

    // Invalid channel and unknown members are refused.
    await assert.rejects(env.groups.createRoom({ name: 'Bad', memberBotIds: ['bot_a'], channelId: 'bad' }), (error: unknown) => (error as { code?: string }).code === 'bots/invalid')
    await assert.rejects(env.groups.createRoom({ name: 'Bad', memberBotIds: ['missing'] }), (error: unknown) => (error as { code?: string }).code === 'bots/invalid')

    const links = await env.groups.listChannelLinks()
    assert.equal(links.length, 2)
    const ops = links.find(link => link.roomId === withChannel.roomId)
    const local = links.find(link => link.roomId === unmapped.roomId)
    assert.deepEqual(ops, {
      roomId: withChannel.roomId, name: 'Ops room', channelId: 'CHN-1',
      memberBotIds: ['bot_a', 'bot_b'], replyMode: 'all', maxRequestDepth: 2,
    })
    assert.equal(local?.channelId, undefined)
    assert.equal(local?.replyMode, 'mentions')
    assert.equal(local?.maxRequestDepth, 4)

    // Update with optimistic rev: bind/unbind channel and change policy.
    const rebound = await env.groups.updateRoom({
      roomId: unmapped.roomId,
      expectedRev: 1,
      patch: { channelId: 'CHN-2', settings: { replyMode: 'mentions', maxRequestDepth: 1 } },
    })
    assert.equal(rebound.channelId, 'CHN-2')
    assert.equal(rebound.rev, 2)
    assert.equal(rebound.settings?.maxRequestDepth, 1)
    await assert.rejects(env.groups.updateRoom({ roomId: unmapped.roomId, expectedRev: 1, patch: { name: 'stale' } }), (error: unknown) => (error as { code?: string }).code === 'bots/conflict')
    const unbound = await env.groups.updateRoom({ roomId: unmapped.roomId, expectedRev: 2, patch: { channelId: null } })
    assert.equal(unbound.channelId, undefined)

    // Frozen legacy tables and counters are undeclared and never written by the mapping service.
    expectFrozenTablesAbsent(env.domain, env.storageDir)
  } finally {
    await env.dispose()
  }
})

test('listChannelLinks Remote is owner-only and the removed group message/request methods stay absent', async () => {
  const env = await createChannelEnv()
  try {
    await env.seedBot('bot_a')
    await env.groups.createRoom({ name: 'Ops room', memberBotIds: ['bot_a'], channelId: 'CHN-1' })
    const owner = new BotAdminService(new Context(), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: { isAvailable: () => false },
      store: env.store,
      groups: env.groups,
    })
    const links = await owner.listChannelLinks()
    assert.equal(links.length, 1)
    assert.equal(links[0]?.channelId, 'CHN-1')

    const invocation = {
      request: { namespace: 'dshBots', method: 'listChannelLinks', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    } as unknown as RemoteInvocation
    const nonOwner = new BotAdminService(new Context().extend({ invocation }), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: { isAvailable: () => false },
      store: env.store,
      groups: env.groups,
    })
    await assert.rejects(nonOwner.listChannelLinks(), (error: unknown) => (error as { code?: string }).code === 'bots/forbidden')
    const proto = BotAdminService.prototype as unknown as Record<string, unknown>
    for (const removed of ['listGroupRooms', 'getGroupRoom', 'createGroupRoom', 'updateGroupRoom', 'listGroupMessages', 'sendGroupMessage', 'listGroupRequests', 'acknowledgeGroupRequest']) {
      assert.equal(removed in proto, false, `${removed} removed`)
    }
  } finally {
    await env.dispose()
  }
})

test('a Bot acts as an Agent Channel participant (request/reply/handoff) through Matter MCP; channel frames feed only the automation thin entry', async () => {
  const env = await createChannelEnv()
  const fake = new FakeMatterServer()
  await fake.start()
  try {
    await env.seedBot('bot_a')
    await env.seedBot('bot_b')
    fake.ensureChannel('CHN-1')
    const client = new HttpMatterChannelClient({ baseUrl: fake.baseUrl, token: async () => fake.token })

    // Bot participant posts a message and asks another member a question (request = reply-linked message).
    const posted = await client.postMessage({ channelId: 'CHN-1', bodyMd: 'Bot A: status check?', requestId: 'r5-post-1' })
    assert.equal(posted.channelId, 'CHN-1')
    assert.equal(posted.kind, 'message')
    const requested = await client.requestHandoff({
      channelId: 'CHN-1', assigneeId: 'USR-bot_b', bodyMd: 'Bot A: please handle item 7', requestId: 'r5-request-1', maxAttempts: 2,
    })
    assert.equal(requested.handoff.status, 'queued')
    assert.equal(requested.handoff.assigneeId, 'USR-bot_b')
    const reply = await client.postMessage({
      channelId: 'CHN-1', bodyMd: 'Bot B: on it', requestId: 'r5-reply-1', replyToMessageId: requested.handoff.requestMessageId,
    })
    assert.equal(reply.kind, 'reply')
    const read = await client.readMessages({ channelId: 'CHN-1', since: 0, limit: 50 })
    assert.equal(read.messages.length, 3)
    assert.equal(read.messages[0]?.bodyMd, 'Bot A: status check?')

    // One authority: Bots never copies Agent Channel messages/requests into legacy group tables.
    expectFrozenTablesAbsent(env.domain, env.storageDir)

    // The shared Matter SSE `channel/message` frame feeds the thin automation entry (not a group message store).
    await env.automations.ingressInboundEvent({ sourceEventId: 'channel:1', eventType: 'channel/message', channelId: 'CHN-1', summary: 'MSG-1' })
    await env.automations.ingressInboundEvent({ sourceEventId: 'channel:2', eventType: 'handoff/queued', channelId: 'CHN-1', summary: 'DSP-1' })
    expectFrozenTablesAbsent(env.domain, env.storageDir)
  } finally {
    await fake.dispose()
    await env.dispose()
  }
})
