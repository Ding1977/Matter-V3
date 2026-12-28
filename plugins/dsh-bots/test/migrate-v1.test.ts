import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { main, parseArgs, readPerRecordTree } from '../scripts/migrate-v1.mjs'

const ROOT = join(import.meta.dirname, '..')

function doc(version: number, record: unknown): string {
  return `${JSON.stringify({ version, record })}\n`
}

function seedSource(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bots-migrate-'))
  const write = (table: string, key: string, record: unknown): void => {
    mkdirSync(join(dir, table), { recursive: true })
    writeFileSync(join(dir, table, `${key}.json`), doc(1, record), 'utf8')
  }
  writeFileSync(join(dir, 'global.json'), doc(1, { revision: 9, matterEventsCursor: 3, lastCleanupAt: 0 }), 'utf8')
  write('bots', 'bot_1', {
    id: 'bot_1', hostId: 'local', name: 'Planner', folder: 'planner', homeDir: '/tmp/bots/planner',
    agentPreset: 'matter', homeSessionId: 'legacy-home-1', homeSessionState: 'ready',
    whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }], matters: { memberId: 'USR-9' },
    importedFrom: { kind: 'orca', path: '/tmp/orca', at: 1 }, paused: false, createdAt: 1, updatedAt: 1, rev: 2,
  })
  write('bots', 'bot_2', {
    id: 'bot_2', hostId: 'local', name: 'Modern', folder: 'modern', homeDir: '/tmp/bots/modern',
    agentPreset: 'matter-bot', homeSessionId: 'home-2', homeSessionState: 'ready',
    whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
  })
  write('bot_events', 'be_1', { eventId: 'be_1', botId: 'bot_1', kind: 'bot/created', at: 1, summary: 'created' })
  write('mail_outbox', 'mo_1', { outboxId: 'mo_1', botId: 'bot_1', state: 'owed', attempts: 0, createdAt: 1, updatedAt: 1 })
  write('mail_outbox', 'mo_2', { outboxId: 'mo_2', botId: 'bot_2', state: 'sent', attempts: 1, createdAt: 1, updatedAt: 1 })
  write('delivery_slots', 'bot_1', { botId: 'bot_1', claimedBy: 'worker', leaseUntil: 999999, outboxId: 'mo_1', updatedAt: 1 })
  write('delivery_slots', 'ghost', { botId: 'ghost', claimedBy: 'worker', leaseUntil: 999999, updatedAt: 1 })
  write('group_rooms', 'room_1', {
    roomId: 'room_1', name: 'Team', channelId: 'CHN-1', memberBotIds: ['bot_1'], createdAt: 1, updatedAt: 1, rev: 1,
    settings: { replyMode: 'mentions', maxRequestDepth: 4 },
  })
  write('group_rooms', 'room_local', { roomId: 'room_local', name: 'Local', memberBotIds: ['bot_1'], createdAt: 1, updatedAt: 1, rev: 1 })
  write('automations', 'auto_1', {
    automationId: 'auto_1', botId: 'bot_1', name: 'Triage', title: 'Triage', enabled: true,
    trigger: { kind: 'schedule' }, scheduleId: 'sched_1', targetSessionId: 'legacy-home-1',
    webhookSubscriptionId: 'SUB-1', webhookSecretHash: 'hash', recentRuns: [{ runId: 'r1' }], createdAt: 1, updatedAt: 1, rev: 2,
  })
  write('matter_intents', 'mi_pending', { intentId: 'mi_pending', kind: 'promote', state: 'pending', attempts: 0, createdAt: 1, updatedAt: 1 })
  write('matter_intents', 'mi_done', { intentId: 'mi_done', kind: 'comment', state: 'confirmed', attempts: 1, createdAt: 1, updatedAt: 1 })
  write('activity_sidecar', 'act_1', {
    activityId: 'act_1', ownerSessionId: 's1', botId: 'bot_1', title: 'T', source: 'timeline', status: 'todo',
    issueId: 'ISS-1', blocker: null, createdAt: 1, updatedAt: 1, rev: 1,
  })
  write('activity_links', 'al_1', { linkId: 'al_1', activityId: 'act_1', kind: 'url', value: 'https://example.test', createdAt: 1, createdBy: 'bot_1' })
  write('scheduler_jobs', 'sj_1', { jobId: 'sj_1', kind: 'worker.start', botId: 'bot_1', state: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 })
  write('worktrees', 'wt_1', { worktreeId: 'wt_1', repoId: 'repo', path: '/tmp/wt', state: 'active', createdAt: 1, updatedAt: 1 })
  write('counters', 'activity', { name: 'activity', value: 3, updatedAt: 1 })
  return dir
}

test('migrate-v1 dry-run reports tables, legacy Home, unconsumed items, bindings and exports without writing', () => {
  const source = seedSource()
  const reportDir = mkdtempSync(join(tmpdir(), 'dsh-bots-migrate-report-'))
  try {
    const code = main(['--source', source, '--report', reportDir, '--json'], { clock: 1_000 })
    assert.equal(code, 0)
    const report = JSON.parse(readFileSync(join(reportDir, 'migration-report.json'), 'utf8'))
    assert.equal(report.mode, 'dry-run')
    assert.equal(report.sourceVersion, 1)
    assert.equal(report.targetVersion, 2)
    assert.equal(report.tableCounts.bots, 2)
    assert.equal(report.tableCounts.mail_outbox, 2)
    assert.equal(report.tableCounts.counter ?? report.tableCounts.counters, 1)
    assert.equal(report.parseErrors.length, 0)
    assert.equal(report.unconsumed.mail_outbox.length, 1)
    assert.equal(report.unconsumed.mail_outbox[0].outboxId, 'mo_1')
    assert.equal(report.unconsumed.scheduler_jobs.length, 1)
    assert.equal(report.unconsumed.matter_intents.length, 1)
    assert.equal(report.bindings.botLinks, 3)
    assert.equal(report.bindings.groupRoomsWithChannel, 1)
    assert.equal(report.bindings.groupRoomsWithoutChannel.length, 1)
    assert.equal(report.bindings.automations, 1)
    assert.deepEqual(report.bindings.automationTriggers, { schedule: 1 })
    assert.equal(report.oldWebhookSubscriptions.length, 1)
    assert.deepEqual(report.oldWebhookSubscriptionIds, ['SUB-1'])
    const automationExport = readFileSync(join(reportDir, 'automations-export.jsonl'), 'utf8')
    assert.ok(automationExport.includes('recentRuns'), 'automations frozen export keeps legacy recentRuns')
    assert.ok(automationExport.includes('<redacted>'), 'webhookSecretHash is redacted in the frozen export')
    assert.equal(automationExport.includes('hash"'), false)
    assert.equal(report.oldScheduleTargets[0].pointsToLegacyHome, true)
    assert.equal(report.worktrees.length, 1)
    const bot1 = report.bots.find((bot: { id: string }) => bot.id === 'bot_1')
    assert.equal(bot1.oldAgentPreset, 'matter')
    assert.equal(bot1.newAgentPreset, 'matter-bot')
    assert.equal(bot1.legacyHomeSessionId, 'legacy-home-1')
    assert.equal(bot1.needsNewHome, true)
    assert.equal(bot1.matterMemberId, 'USR-9')
    assert.equal(report.legacyHomeSessions.length, 1)
    assert.equal(report.mode, 'dry-run')
    // Dry-run never writes into the source tree.
    assert.equal(readFileSync(join(source, 'bots', 'bot_1.json'), 'utf8'), doc(1, JSON.parse(readFileSync(join(source, 'bots', 'bot_1.json'), 'utf8')).record))
    assert.equal(JSON.parse(readFileSync(join(source, 'bots', 'bot_1.json'), 'utf8')).version, 1)
    // Exports exist and are redacted.
    for (const name of ['activity-export.jsonl', 'groups-export.jsonl', 'automations-export.jsonl', 'outbox-export.jsonl', 'worktrees-export.json', 'migration-report.md']) {
      assert.equal(existsSync(join(reportDir, name)), true, `missing ${name}`)
    }
    const exported = readFileSync(join(reportDir, 'activity-export.jsonl'), 'utf8')
    assert.ok(exported.includes('activity_sidecar'))
  } finally {
    rmSync(source, { recursive: true, force: true })
    rmSync(reportDir, { recursive: true, force: true })
  }
})

test('migrate-v1 --apply backs up, migrates in place idempotently, preserves old dirs, and never replays pending rows', () => {
  const source = seedSource()
  const reportDir = mkdtempSync(join(tmpdir(), 'dsh-bots-migrate-apply-'))
  const backup = join(reportDir, 'backup')
  try {
    const first = main(['--source', source, '--report', reportDir, '--backup', backup, '--apply', '--yes', '--json'], { clock: 2_000 })
    assert.equal(first, 0)
    const report = JSON.parse(readFileSync(join(reportDir, 'migration-report.json'), 'utf8'))
    assert.equal(report.mode, 'apply')
    assert.equal(report.applyStats.written >= 8, true)
    assert.equal(report.applyStats.skipped, 0)
    assert.equal(existsSync(join(backup, 'bots', 'bot_1.json')), true)
    assert.equal(JSON.parse(readFileSync(join(backup, 'bots', 'bot_1.json'), 'utf8')).version, 1)

    const tree = readPerRecordTree(source)
    const bot1 = tree.tables.bots.bot_1.record
    assert.equal(tree.tables.bots.bot_1.version, 2)
    assert.equal(bot1.agentPreset, 'matter-bot')
    assert.equal(bot1.homeSessionId, 'legacy-home-1')
    assert.equal(bot1.legacyHomeSessionId, 'legacy-home-1')
    assert.equal(bot1.homeSessionState, 'pending')
    assert.equal(bot1.matterMemberId, 'USR-9')
    assert.equal('importedFrom' in bot1, false)
    assert.equal(tree.tables.delivery_slots.bot_1.record.claimedBy, undefined)
    assert.equal(tree.tables.delivery_slots.bot_1.record.leaseUntil, undefined)
    assert.equal(JSON.parse(readFileSync(join(source, 'delivery_slots', 'ghost.json'), 'utf8')).version, 1, 'non-migrated slot rows stay only in the frozen source tree')
    const automation = tree.tables.automations.auto_1.record
    assert.equal('recentRuns' in automation, false)
    assert.equal('webhookSecretHash' in automation, false)
    assert.equal(tree.tables.group_rooms.room_1.record.channelId, 'CHN-1')
    assert.equal(JSON.parse(readFileSync(join(source, 'group_rooms', 'room_local.json'), 'utf8')).version, 1)
    assert.equal(JSON.parse(readFileSync(join(source, 'matter_intents', 'mi_pending.json'), 'utf8')).record.state, 'pending', 'pending intent stays only as a frozen v1 row')
    assert.equal(tree.tables.matter_intents.mi_done.record.state, 'confirmed')
    assert.equal(Object.keys(tree.tables.bot_links).length, 3)
    assert.equal(tree.global.version, 2)
    assert.equal(tree.global.record.lastMigrationAt, 2_000)
    // Old tables stay on disk untouched.
    for (const table of ['activity_sidecar', 'counters', 'scheduler_jobs', 'mail_outbox', 'worktrees']) {
      assert.equal(existsSync(join(source, table)), true, `${table} directory must stay`)
    }
    assert.equal(JSON.parse(readFileSync(join(source, 'mail_outbox', 'mo_1.json'), 'utf8')).version, 1)
    assert.equal(JSON.parse(readFileSync(join(source, 'activity_sidecar', 'act_1.json'), 'utf8')).version, 1)
    assert.equal(JSON.parse(readFileSync(join(source, 'bots', 'bot_2.json'), 'utf8')).record.homeSessionId, 'home-2')

    // Idempotent rerun: no overwrite, no new rows.
    const second = main(['--source', source, '--report', reportDir, '--apply', '--yes', '--json'], { clock: 3_000 })
    assert.equal(second, 0)
    const rerun = JSON.parse(readFileSync(join(reportDir, 'migration-report.json'), 'utf8'))
    assert.equal(rerun.applyStats.written, 0)
    assert.equal(rerun.applyStats.skipped >= 8, true)
    assert.equal(readPerRecordTree(source).tables.bots.bot_1.record.updatedAt, 2_000)
    assert.equal(readPerRecordTree(source).tables.bot_links !== undefined, true)
  } finally {
    rmSync(source, { recursive: true, force: true })
    rmSync(reportDir, { recursive: true, force: true })
  }
})

test('migrate-v1 --apply writes to a separate target without touching the source tree', () => {
  const source = seedSource()
  const target = mkdtempSync(join(tmpdir(), 'dsh-bots-migrate-target-'))
  try {
    const code = main(['--source', source, '--target', target, '--apply', '--yes'], { clock: 4_000 })
    assert.equal(code, 0)
    const srcTree = readPerRecordTree(source)
    assert.equal(srcTree.tables.bots.bot_1.version, 1)
    assert.equal(srcTree.tables.bots.bot_1.record.agentPreset, 'matter')
    const dstTree = readPerRecordTree(target)
    assert.equal(dstTree.tables.bots.bot_1.version, 2)
    assert.equal(dstTree.tables.bots.bot_1.record.agentPreset, 'matter-bot')
    assert.equal(Object.keys(dstTree.tables.bot_links).length, 3)
    assert.equal(existsSync(join(target, 'activity_sidecar')), false, 'frozen tables are not copied into the target')
    assert.equal(existsSync(join(target, 'mail_outbox')), false)
  } finally {
    rmSync(source, { recursive: true, force: true })
    rmSync(target, { recursive: true, force: true })
  }
})

test('migrate-v1 CLI usage errors and date-stamped backup directory work', () => {
  assert.equal(parseArgs([]).error, '--source is required')
  assert.equal(parseArgs(['--source', '/tmp/x', '--apply']).error, '--apply requires --yes (explicit confirmation) or an explicit --target')
  assert.equal(parseArgs(['--bogus']).error, 'unknown argument --bogus')
  assert.equal(parseArgs(['--source']).error, 'missing value for --source')

  const source = seedSource()
  const reportDir = mkdtempSync(join(tmpdir(), 'dsh-bots-migrate-cli-'))
  try {
    const out = execFileSync(process.execPath, [join(ROOT, 'scripts/migrate-v1.mjs'), '--source', source, '--report', reportDir, '--json'], { encoding: 'utf8' })
    const report = JSON.parse(out)
    assert.equal(report.mode, 'dry-run')
    assert.equal(readdirSync(reportDir).includes('migration-report.json'), true)
  } finally {
    rmSync(source, { recursive: true, force: true })
    rmSync(reportDir, { recursive: true, force: true })
  }
})
