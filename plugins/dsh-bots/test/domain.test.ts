import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DSH_BOTS_GLOBAL_INITIAL,
  dshBotsDomain,
  dshBotsGlobalSchema,
  isUnknownStateError,
} from '../src/host/domain.ts'
import { createStorageHarness } from './support.ts'

const EXPECTED_TABLES = [
  'bots',
  'bot_events',
  'counters',
  'activity_sidecar',
  'activity_events',
  'activity_links',
  'activity_usage',
  'mail_outbox',
  'delivery_slots',
  'scheduler_jobs',
  'worker_runs',
  'group_rooms',
  'group_messages',
  'group_requests',
  'group_matter_links',
  'automations',
  'matter_intents',
  'idempotency_keys',
  'worktrees',
  'bot_shares',
]

const SAMPLES: Record<string, Record<string, unknown>> = {
  bots: {
    id: 'bot_1', hostId: 'local', name: 'Planner', folder: 'planner', homeDir: '/tmp/bots/planner',
    agentPreset: 'matter', homeSessionState: 'pending', whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 0,
  },
  bot_events: { eventId: 'be_1', botId: 'bot_1', kind: 'bot/created', at: 1 },
  counters: { name: 'activity', value: 1, updatedAt: 1 },
  activity_sidecar: {
    activityId: 'act_1', ownerSessionId: 's_1', botId: 'bot_1', title: 'First activity', source: 'timeline',
    status: 'todo', blocker: null, rev: 0, createdAt: 1, updatedAt: 1,
  },
  activity_events: {
    eventId: 'ae_1', seq: 1, activityId: 'act_1', botId: 'bot_1', at: 1, kind: 'activity/registered',
    actor: { kind: 'system' }, summary: 'registered', mail: 'none', rev: 1,
  },
  activity_links: {
    linkId: 'al_1', seq: 1, activityId: 'act_1', kind: 'url', value: 'https://example.test', createdAt: 1, createdBy: 'bot_1',
  },
  activity_usage: {
    usageId: 'au_1', botId: 'bot_1', at: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, toolCalls: 0,
  },
  mail_outbox: {
    outboxId: 'mo_1', activityId: 'act_1', botId: 'bot_1', state: 'owed', attempts: 0, createdAt: 1, updatedAt: 1,
  },
  delivery_slots: { botId: 'bot_1', updatedAt: 1 },
  scheduler_jobs: {
    jobId: 'sj_1', kind: 'activity.wake', state: 'queued', attempts: 0, createdAt: 1, updatedAt: 1,
  },
  worker_runs: {
    workerRunId: 'wr_1', activityId: 'act_1', botId: 'bot_1', adapter: 'opencode2', status: 'queued',
    attempt: 0, createdAt: 1, updatedAt: 1,
  },
  group_rooms: {
    roomId: 'rm_1', name: 'Planning', memberBotIds: ['bot_1', 'bot_2'],
    settings: { replyMode: 'mentions', maxRequestDepth: 4 }, createdBy: 'owner', createdAt: 1, updatedAt: 1, rev: 1,
  },
  group_messages: {
    messageId: 'gm_1', roomId: 'rm_1', seq: 1, author: { kind: 'bot', id: 'bot_1' }, text: 'hello',
    mentions: ['bot_2'], followUps: 'queue', createdAt: 1, deliveredTo: [],
  },
  group_requests: {
    requestId: 'gr_1', roomId: 'rm_1', fromBotId: 'bot_1', toBotId: 'bot_2', kind: 'handoff', state: 'sending',
    depth: 1, chainId: 'gr_1', retries: 0, createdAt: 1, updatedAt: 1, rev: 1,
  },
  group_matter_links: {
    linkId: 'gml_1', roomId: 'rm_1', direction: 'out', matterChannelId: 'CHN-1',
    matterMessageId: 'MSG-1', roomMessageId: 'gm_1', createdAt: 1,
  },
  automations: { automationId: 'auto_1', name: 'Morning triage', enabled: true, createdAt: 1, updatedAt: 1 },
  matter_intents: {
    intentId: 'mi_1', kind: 'promote', state: 'pending', attempts: 0, createdAt: 1, updatedAt: 1,
  },
  idempotency_keys: { scope: 'createBot', requestId: 'req_1', createdAt: 1, expiresAt: 2 },
  worktrees: { worktreeId: 'repo::wt', repoId: 'repo', path: '/tmp/wt', createdAt: 1, updatedAt: 1 },
  bot_shares: { shareId: 'share_1', botId: 'bot_1', createdAt: 1 },
}

test('dsh_bots v1 declaration freezes domain metadata and table skeletons', () => {
  assert.equal(dshBotsDomain.name, 'dsh_bots')
  assert.equal(dshBotsDomain.version, 1)
  assert.equal(dshBotsDomain.layout, 'per-record')
  assert.equal('invalidRecords' in dshBotsDomain, false)
  assert.deepEqual(Object.keys(dshBotsDomain.tables).sort(), [...EXPECTED_TABLES].sort())
  assert.deepEqual(DSH_BOTS_GLOBAL_INITIAL, { revision: 0, matterEventsCursor: 0, lastCleanupAt: 0 })
  assert.deepEqual(dshBotsGlobalSchema.parse(DSH_BOTS_GLOBAL_INITIAL), DSH_BOTS_GLOBAL_INITIAL)
  assert.equal(dshBotsGlobalSchema.safeParse(null).success, false)
  assert.equal(dshBotsGlobalSchema.safeParse({ revision: -1, matterEventsCursor: 0, lastCleanupAt: 0 }).success, false)
})

test('table schemas round-trip minimal records and reject malformed anchors', () => {
  const tables = dshBotsDomain.tables as Record<string, { valueSchema: { parse(value: unknown): unknown } }>
  for (const [name, sample] of Object.entries(SAMPLES)) {
    const table = tables[name]
    assert.ok(table, `missing table declaration ${name}`)
    assert.deepEqual(table.valueSchema.parse(sample), sample)
  }
  const bots = tables.bots
  assert.ok(bots)
  assert.throws(() => bots.valueSchema.parse({ ...SAMPLES.bots, id: 42 }))
  assert.throws(() => bots.valueSchema.parse({ ...SAMPLES.bots, homeSessionState: 'unknown' }))
  const sidecar = tables.activity_sidecar
  assert.ok(sidecar)
  assert.throws(() => sidecar.valueSchema.parse({ ...SAMPLES.activity_sidecar, source: 'unknown' }))
  assert.throws(() => sidecar.valueSchema.parse({ ...SAMPLES.activity_sidecar, blocker: { kind: 'robot', since: 1 } }))
  const events = tables.activity_events
  assert.ok(events)
  assert.throws(() => events.valueSchema.parse({ ...SAMPLES.activity_events, mail: 'later' }))
  assert.throws(() => events.valueSchema.parse({ ...SAMPLES.activity_events, kind: 'activity/unknown' }))
  const links = tables.activity_links
  assert.ok(links)
  assert.throws(() => links.valueSchema.parse({ ...SAMPLES.activity_links, kind: 'unknown' }))
  const groupMessages = tables.group_messages
  assert.ok(groupMessages)
  assert.throws(() => groupMessages.valueSchema.parse({ ...SAMPLES.group_messages, text: 'x'.repeat(8193) }))
  const groupRequests = tables.group_requests
  assert.ok(groupRequests)
  assert.throws(() => groupRequests.valueSchema.parse({ ...SAMPLES.group_requests, state: 'open' }))
  const groupRooms = tables.group_rooms
  assert.ok(groupRooms)
  assert.throws(() => groupRooms.valueSchema.parse({ ...SAMPLES.group_rooms, settings: { replyMode: 'bogus', maxRequestDepth: 4 } }))
  // Loose per-record schemas keep later-slice fields intact rather than stripping them.
  assert.deepEqual(bots.valueSchema.parse({ ...SAMPLES.bots, futureField: 'kept' }), {
    ...SAMPLES.bots,
    futureField: 'kept',
  })
})

test('domain opens, persists through per-record storage, and closes cleanly', async () => {
  const harness = await createStorageHarness()
  try {
    const domain = await harness.facility.open(dshBotsDomain)
    assert.deepEqual(domain.global.get(), DSH_BOTS_GLOBAL_INITIAL)
    await domain.table('bots').put('bot_1', SAMPLES.bots as never)
    await domain.global.set({ revision: 3, matterEventsCursor: 2, lastCleanupAt: 1 })
    await domain.close()

    const reopened = await harness.facility.open(dshBotsDomain)
    assert.deepEqual(reopened.table('bots').get('bot_1'), SAMPLES.bots)
    assert.equal(reopened.global.get().revision, 3)
    await reopened.close()
  } finally {
    await harness.dispose()
  }
})

test('unknown-state helper recognizes the backend quarantine code only', () => {
  assert.equal(isUnknownStateError({ code: 'unknown-state' }), true)
  assert.equal(isUnknownStateError(Object.assign(new Error('unknown'), { code: 'unknown-state' })), true)
  assert.equal(isUnknownStateError({ code: 'closed' }), false)
  assert.equal(isUnknownStateError(null), false)
  assert.equal(isUnknownStateError('unknown-state'), false)
})
