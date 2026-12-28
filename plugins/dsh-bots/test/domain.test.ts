import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
  'bot_links',
  'event_cursors',
  'mail_outbox',
  'delivery_slots',
  'scheduler_jobs',
  'worker_runs',
  'group_rooms',
  'automations',
  'matter_intents',
  'idempotency_keys',
  'bot_shares',
]

/** Frozen legacy tables whose declarations were removed in #186 (directories stay on disk). */
const REMOVED_LEGACY_TABLES = ['counters', 'group_messages', 'group_requests', 'group_matter_links', 'worktrees', 'activity_sidecar', 'activity_events', 'activity_links', 'activity_usage'] as const

const SAMPLES: Record<string, Record<string, unknown>> = {
  bots: {
    id: 'bot_1', hostId: 'local', name: 'Planner', folder: 'planner', homeDir: '/tmp/bots/planner',
    agentPreset: 'matter', homeSessionState: 'pending', whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 0,
  },
  bot_events: { eventId: 'be_1', botId: 'bot_1', kind: 'bot/created', at: 1 },
  bot_links: { linkId: 'bl_1', botId: 'bot_1', issueId: 'ISS-1', kind: 'issue', value: 'ISS-1', createdAt: 1 },
  event_cursors: { cursorKey: 'matter-events', cursor: 5, updatedAt: 1 },
  mail_outbox: {
    outboxId: 'mo_1', botId: 'bot_1', state: 'owed', attempts: 0, createdAt: 1, updatedAt: 1,
  },
  delivery_slots: { botId: 'bot_1', updatedAt: 1 },
  scheduler_jobs: {
    jobId: 'sj_1', kind: 'activity.wake', state: 'queued', attempts: 0, createdAt: 1, updatedAt: 1,
  },
  worker_runs: {
    workerRunId: 'wr_1', issueId: 'ISS-1', botId: 'bot_1', adapter: 'opencode2', status: 'queued',
    attempt: 0, createdAt: 1, updatedAt: 1,
  },
  group_rooms: {
    roomId: 'rm_1', name: 'Planning', memberBotIds: ['bot_1', 'bot_2'],
    settings: { replyMode: 'mentions', maxRequestDepth: 4 }, createdBy: 'owner', createdAt: 1, updatedAt: 1, rev: 1,
  },
  automations: { automationId: 'auto_1', name: 'Morning triage', enabled: true, createdAt: 1, updatedAt: 1 },
  matter_intents: {
    intentId: 'mi_1', kind: 'assign', state: 'pending', attempts: 0, issueId: 'ISS-1', requestId: 'req_1',
    sourceId: 's:1:0', createdAt: 1, updatedAt: 1,
  },
  idempotency_keys: { scope: 'createBot', requestId: 'req_1', createdAt: 1, expiresAt: 2 },
  bot_shares: { shareId: 'share_1', botId: 'bot_1', createdAt: 1 },
}

test('dsh_bots v5 declaration removes the #186 frozen legacy tables, keeps compatible versions, and keeps bot_shares reserved', () => {
  assert.equal(dshBotsDomain.name, 'dsh_bots')
  assert.equal(dshBotsDomain.version, 5)
  assert.deepEqual(dshBotsDomain.compatibleVersions, [1, 2, 3, 4])
  assert.equal(dshBotsDomain.layout, 'per-record')
  assert.equal('invalidRecords' in dshBotsDomain, false)
  assert.deepEqual(Object.keys(dshBotsDomain.tables).sort(), [...EXPECTED_TABLES].sort())
  assert.deepEqual(DSH_BOTS_GLOBAL_INITIAL, { revision: 0, matterEventsCursor: 0, lastCleanupAt: 0 })
  assert.deepEqual(dshBotsGlobalSchema.parse(DSH_BOTS_GLOBAL_INITIAL), DSH_BOTS_GLOBAL_INITIAL)
  assert.deepEqual(dshBotsGlobalSchema.parse({ ...DSH_BOTS_GLOBAL_INITIAL, lastMigrationAt: 9 }), {
    ...DSH_BOTS_GLOBAL_INITIAL, lastMigrationAt: 9,
  })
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
  // #186 removed the frozen legacy declarations (Activity, group messages/requests/links, counters, worktrees).
  for (const removed of REMOVED_LEGACY_TABLES) {
    assert.equal(tables[removed], undefined, `${removed} declaration must be removed`)
  }
  assert.ok(tables.bot_shares, 'bot_shares stays declared as the unused L3 reservation')
  const intents = tables.matter_intents
  assert.ok(intents)
  assert.throws(() => intents.valueSchema.parse({ ...SAMPLES.matter_intents, state: 'paused' }))
  const groupRooms = tables.group_rooms
  assert.ok(groupRooms)
  assert.throws(() => groupRooms.valueSchema.parse({ ...SAMPLES.group_rooms, settings: { replyMode: 'bogus', maxRequestDepth: 4 } }))
  // R5 thinned table shapes stay valid after #186 removed the frozen legacy declarations.
  const automations = tables.automations
  assert.ok(automations)
  const rule = {
    automationId: 'aut_1', botId: 'bot_1', name: 'Morning triage', enabled: true,
    trigger: { kind: 'schedule', timing: { kind: 'every', every_seconds: 60 } },
    scheduleId: 'schedule-1', targetSessionId: 'session-1', issueId: 'ISS-1', channelId: 'CHN-1', rev: 2,
    createdAt: 1, updatedAt: 2,
  }
  assert.deepEqual(automations.valueSchema.parse(rule), rule)
  const outbox = tables.mail_outbox
  assert.ok(outbox)
  assert.deepEqual(outbox.valueSchema.parse({ ...SAMPLES.mail_outbox, channelId: 'CHN-1' }), { ...SAMPLES.mail_outbox, channelId: 'CHN-1' })
  // v4 worker_runs keeps the §2.2 fields (status mirrors state; sessionId/worktree/summary/prUrl bounded by looseObject).
  const workerRuns = tables.worker_runs
  assert.ok(workerRuns)
  const v4Run = {
    workerRunId: 'wr_2', issueId: 'ISS-1', botId: 'bot_1', hostId: 'local', adapter: 'dsh-session', status: 'succeeded',
    sessionId: 'session-w2', worktree: '/tmp/wt', worktreeAdapter: 'dsh-worktrees', prUrl: 'https://example.invalid/pr/1',
    attempt: 1, maxAttempts: 6, startedAt: 10, finishedAt: 20, summary: 'done', rev: 2, createdAt: 10, updatedAt: 20,
  }
  assert.deepEqual(workerRuns.valueSchema.parse(v4Run), v4Run)
  assert.throws(() => workerRuns.valueSchema.parse({ ...v4Run, adapter: 'bogus' }))
  // scheduler_jobs keeps the §2.2 issueId join key on the loose table.
  const schedulerJobs = tables.scheduler_jobs
  assert.ok(schedulerJobs)
  assert.deepEqual(schedulerJobs.valueSchema.parse({ ...SAMPLES.scheduler_jobs, issueId: 'ISS-1', workerRunId: 'wr_1' }), {
    ...SAMPLES.scheduler_jobs, issueId: 'ISS-1', workerRunId: 'wr_1',
  })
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

test('#186: opening a v5 domain with frozen legacy table directories keeps them on disk and undeclared', async () => {
  const harness = await createStorageHarness()
  try {
    const unit = join(harness.dir, 'dsh_bots')
    mkdirSync(join(unit, 'bots'), { recursive: true })
    writeFileSync(join(unit, 'global.json'), JSON.stringify({ version: 5, record: { revision: 7, matterEventsCursor: 0, lastCleanupAt: 0 } }) + '\n')
    const legacyDoc = (table: string, key: string, record: Record<string, unknown>): string => {
      mkdirSync(join(unit, table), { recursive: true })
      const text = JSON.stringify({ version: 5, record }) + '\n'
      writeFileSync(join(unit, table, `${key}.json`), text)
      return text
    }
    const expectedLegacy: Record<string, { readonly key: string; readonly text: string }> = {}
    expectedLegacy.group_messages = { key: 'gm_old', text: legacyDoc('group_messages', 'gm_old', { messageId: 'gm_old', roomId: 'rm_1', seq: 1, text: 'legacy', createdAt: 1 }) }
    expectedLegacy.group_requests = { key: 'gr_old', text: legacyDoc('group_requests', 'gr_old', { requestId: 'gr_old', roomId: 'rm_1', kind: 'handoff', state: 'done', createdAt: 1, updatedAt: 1 }) }
    expectedLegacy.group_matter_links = { key: 'gml_old', text: legacyDoc('group_matter_links', 'gml_old', { linkId: 'gml_old', roomId: 'rm_1', createdAt: 1 }) }
    expectedLegacy.counters = { key: 'activity', text: legacyDoc('counters', 'activity', { name: 'activity', value: 3, updatedAt: 1 }) }
    expectedLegacy.worktrees = { key: 'wt_old', text: legacyDoc('worktrees', 'wt_old', { worktreeId: 'wt_old', repoId: 'repo', path: '/tmp/wt', createdAt: 1, updatedAt: 1 }) }
    expectedLegacy.activity_sidecar = { key: 'act_old', text: legacyDoc('activity_sidecar', 'act_old', { activityId: 'act_old', botId: 'bot_1', title: 'legacy', status: 'todo', createdAt: 1, updatedAt: 1, rev: 1 }) }

    const domain = await harness.facility.open(dshBotsDomain)
    try {
      assert.equal(domain.global.get().revision, 7)
      assert.equal([...domain.table('bots').entries()].length, 0)
      for (const table of REMOVED_LEGACY_TABLES) {
        assert.throws(() => domain.table(table as never), /declares no table/, `${table} must not be readable through the domain`)
      }
    } finally {
      await domain.close()
    }
    // The legacy directories and their documents stay untouched on disk.
    for (const [table, expected] of Object.entries(expectedLegacy)) {
      const file = join(unit, table, `${expected.key}.json`)
      assert.equal(existsSync(file), true, `${table} legacy directory must stay on disk`)
      assert.equal(readFileSync(file, 'utf8'), expected.text, `${table} legacy document must stay byte-identical`)
    }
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


test('v1 per-record documents remain readable under the compatible v5 domain and keep legacy fields', async () => {
  const harness = await createStorageHarness()
  try {
    const unit = join(harness.dir, 'dsh_bots')
    mkdirSync(join(unit, 'bots'), { recursive: true })
    writeFileSync(join(unit, 'global.json'), JSON.stringify({ version: 1, record: { revision: 4, matterEventsCursor: 1, lastCleanupAt: 0 } }) + '\n')
    writeFileSync(join(unit, 'bots', 'bot_legacy.json'), JSON.stringify({
      version: 1,
      record: {
        id: 'bot_legacy', name: 'Legacy', folder: 'legacy', homeDir: '/tmp/bots/legacy',
        agentPreset: 'matter', homeSessionId: 'legacy-home', homeSessionState: 'ready',
        whoCanAsk: [], matters: { memberId: 'USR-7' }, importedFrom: { kind: 'orca', path: '/tmp/orca', at: 1 },
        paused: false, createdAt: 1, updatedAt: 1, rev: 1,
      },
    }) + '\n')
    const domain = await harness.facility.open(dshBotsDomain)
    assert.equal(domain.global.get().revision, 4)
    const row = domain.table('bots').get('bot_legacy') as Record<string, unknown>
    assert.equal(row.agentPreset, 'matter')
    assert.equal(row.homeSessionId, 'legacy-home')
    assert.deepEqual(row.matters, { memberId: 'USR-7' })
    assert.deepEqual(domain.table('bot_links').entries().next().done, true)
    await domain.close()
  } finally {
    await harness.dispose()
  }
})
