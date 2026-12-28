/**
 * Isolated v1→v2 migration evidence runner: seeds a disposable v1 `dsh_bots`
 * tree under a temp directory, runs `scripts/migrate-v1.mjs` dry-run and
 * `--apply --yes --backup`, and copies the reports into the R2 evidence dir.
 * Never touches real ~/.dsh/storages or ~/.dsh/profiles.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const PLUGIN = resolve(EVID, '..')
const SCRIPT = join(PLUGIN, 'scripts/migrate-v1.mjs')

const ROOT = mkdtempSync(join(tmpdir(), 'r2-migrate-'))
const SRC = join(ROOT, 'dsh_bots')
const DRY_REPORT = join(ROOT, 'dry-report')
const APPLY_REPORT = join(ROOT, 'apply-report')
const BACKUP = join(ROOT, 'backup')
mkdirSync(SRC, { recursive: true })

const doc = (version, record) => `${JSON.stringify({ version, record })}\n`
const write = (table, key, record) => {
  mkdirSync(join(SRC, table), { recursive: true })
  writeFileSync(join(SRC, table, `${key}.json`), doc(1, record), 'utf8')
}
writeFileSync(join(SRC, 'global.json'), doc(1, { revision: 7, matterEventsCursor: 2, lastCleanupAt: 0 }), 'utf8')
write('bots', 'bot_a', {
  id: 'bot_a', hostId: 'local', name: 'Alpha', folder: 'alpha', homeDir: '/tmp/bots/alpha',
  agentPreset: 'matter', homeSessionId: 'legacy-home-a', homeSessionState: 'ready',
  whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }], matters: { memberId: 'USR-9' },
  importedFrom: { kind: 'orca', path: '/tmp/orca', at: 1 }, paused: false, createdAt: 1, updatedAt: 1, rev: 1,
})
write('bot_events', 'be_a', { eventId: 'be_a', botId: 'bot_a', kind: 'bot/created', at: 1, summary: 'created' })
write('mail_outbox', 'mo_owed', { outboxId: 'mo_owed', botId: 'bot_a', state: 'owed', attempts: 0, createdAt: 1, updatedAt: 1 })
write('delivery_slots', 'bot_a', { botId: 'bot_a', claimedBy: 'worker', leaseUntil: 999999, updatedAt: 1 })
write('group_rooms', 'room_channel', {
  roomId: 'room_channel', name: 'Team', channelId: 'CHN-1', memberBotIds: ['bot_a'],
  settings: { replyMode: 'mentions', maxRequestDepth: 4 }, createdAt: 1, updatedAt: 1, rev: 1,
})
write('group_rooms', 'room_local', { roomId: 'room_local', name: 'Local', memberBotIds: ['bot_a'], createdAt: 1, updatedAt: 1, rev: 1 })
write('automations', 'auto_a', {
  automationId: 'auto_a', botId: 'bot_a', name: 'Triage', enabled: true, trigger: { kind: 'schedule' },
  scheduleId: 'sched_1', targetSessionId: 'legacy-home-a', webhookSubscriptionId: 'SUB-1',
  webhookSecretHash: 'secret-hash', recentRuns: [{ runId: 'r1' }], createdAt: 1, updatedAt: 1, rev: 1,
})
write('matter_intents', 'mi_pending', { intentId: 'mi_pending', kind: 'promote', state: 'pending', attempts: 0, createdAt: 1, updatedAt: 1 })
write('matter_intents', 'mi_done', { intentId: 'mi_done', kind: 'comment', state: 'confirmed', attempts: 1, createdAt: 1, updatedAt: 1 })
write('activity_sidecar', 'act_a', {
  activityId: 'act_a', ownerSessionId: 's1', botId: 'bot_a', title: 'T', source: 'timeline', status: 'todo',
  issueId: 'ISS-1', blocker: null, createdAt: 1, updatedAt: 1, rev: 1,
})
write('scheduler_jobs', 'sj_a', { jobId: 'sj_a', kind: 'worker.start', botId: 'bot_a', state: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 })
write('worktrees', 'wt_a', { worktreeId: 'wt_a', repoId: 'repo', path: '/tmp/wt', state: 'active', createdAt: 1, updatedAt: 1 })
write('counters', 'activity', { name: 'activity', value: 3, updatedAt: 1 })

const summary = { startedAt: new Date().toISOString(), checks: {} }
try {
  // Dry-run: stdout JSON, no write to source.
  const dryOut = execFileSync(process.execPath, [SCRIPT, '--source', SRC, '--report', DRY_REPORT, '--json'], { encoding: 'utf8' })
  const dry = JSON.parse(dryOut)
  const sourceBotAfterDry = JSON.parse(readFileSync(join(SRC, 'bots', 'bot_a.json'), 'utf8'))
  summary.dry = {
    mode: dry.mode,
    sourceVersion: dry.sourceVersion,
    targetVersion: dry.targetVersion,
    tableCounts: dry.tableCounts,
    unconsumed: { outbox: dry.unconsumed.mail_outbox.length, jobs: dry.unconsumed.scheduler_jobs.length, intents: dry.unconsumed.matter_intents.length },
    bindings: dry.bindings,
    oldWebhookSubscriptions: dry.oldWebhookSubscriptions.length,
    oldScheduleTargets: dry.oldScheduleTargets.length,
    worktrees: dry.worktrees.length,
    dryRunDidNotWriteSource: sourceBotAfterDry.version === 1,
  }

  // Apply: backup first; idempotent second run.
  execFileSync(process.execPath, [SCRIPT, '--source', SRC, '--report', APPLY_REPORT, '--backup', BACKUP, '--apply', '--yes', '--json'], { encoding: 'utf8' })
  const applied = JSON.parse(readFileSync(join(APPLY_REPORT, 'migration-report.json'), 'utf8'))
  const appliedBotUpdatedAt = JSON.parse(readFileSync(join(SRC, 'bots', 'bot_a.json'), 'utf8')).record.updatedAt
  const botA = JSON.parse(readFileSync(join(SRC, 'bots', 'bot_a.json'), 'utf8'))
  const slotA = JSON.parse(readFileSync(join(SRC, 'delivery_slots', 'bot_a.json'), 'utf8'))
  const autoA = JSON.parse(readFileSync(join(SRC, 'automations', 'auto_a.json'), 'utf8'))
  const globalAfter = JSON.parse(readFileSync(join(SRC, 'global.json'), 'utf8'))
  summary.apply = {
    mode: applied.mode,
    applyStats: applied.applyStats,
    backupVersion: JSON.parse(readFileSync(join(BACKUP, 'bots', 'bot_a.json'), 'utf8')).version,
    bot: {
      version: botA.version, agentPreset: botA.record.agentPreset,
      legacyHomeSessionId: botA.record.legacyHomeSessionId, homeSessionId: botA.record.homeSessionId,
      homeSessionState: botA.record.homeSessionState, matterMemberId: botA.record.matterMemberId,
      hasImportedFrom: 'importedFrom' in botA.record,
    },
    slotLeaseCleared: slotA.record.claimedBy === undefined && slotA.record.leaseUntil === undefined,
    automationRuleOnly: !('recentRuns' in autoA.record) && !('webhookSecretHash' in autoA.record),
    oldTablesKeptOnDisk: existsSync(join(SRC, 'activity_sidecar', 'act_a.json')) && existsSync(join(SRC, 'mail_outbox', 'mo_owed.json')),
    botLinksCount: applied.applyStats.tables?.bot_links?.written ?? 0,
    globalVersion: globalAfter.version,
    lastMigrationAt: typeof globalAfter.record.lastMigrationAt === 'number',
    frozenExports: ['activity-export.jsonl', 'groups-export.jsonl', 'outbox-export.jsonl', 'worktrees-export.json'].map(name => existsSync(join(APPLY_REPORT, name))),
  }
  const rerunOut = execFileSync(process.execPath, [SCRIPT, '--source', SRC, '--report', APPLY_REPORT, '--apply', '--yes', '--json'], { encoding: 'utf8' })
  const rerun = JSON.parse(rerunOut)
  const rerunBotUpdatedAt = JSON.parse(readFileSync(join(SRC, 'bots', 'bot_a.json'), 'utf8')).record.updatedAt
  summary.rerun = { written: rerun.applyStats.written, skipped: rerun.applyStats.skipped, botUpdatedAtStable: rerunBotUpdatedAt === appliedBotUpdatedAt }

  summary.checks.dryRunOnly = summary.dry.mode === 'dry-run' && summary.dry.dryRunDidNotWriteSource === true
  summary.checks.applyMigrated = summary.apply.bot.version === 2
    && summary.apply.bot.agentPreset === 'matter-bot'
    && summary.apply.bot.legacyHomeSessionId === 'legacy-home-a'
    && summary.apply.bot.legacyHomeSessionId === summary.apply.bot.homeSessionId
    && summary.apply.bot.homeSessionState === 'pending'
    && summary.apply.bot.matterMemberId === 'USR-9'
    && summary.apply.bot.hasImportedFrom === false
    && summary.apply.slotLeaseCleared === true
    && summary.apply.automationRuleOnly === true
    && summary.apply.oldTablesKeptOnDisk === true
    && summary.apply.backupVersion === 1
  summary.checks.rerunIdempotent = summary.rerun.written === 0 && summary.rerun.skipped > 0 && summary.rerun.botUpdatedAtStable === true
  summary.ok = Object.values(summary.checks).every(Boolean)
  summary.finishedAt = new Date().toISOString()

  // Copy evidence files.
  cpSync(DRY_REPORT, join(EVID, 'migration-dry-run'), { recursive: true })
  for (const name of ['migration-report.json', 'migration-report.md']) {
    writeFileSync(join(EVID, `migration-apply-${name}`), readFileSync(join(APPLY_REPORT, name), 'utf8'))
  }
  writeFileSync(join(EVID, 'migration-check.json'), JSON.stringify(summary, null, 2) + '\n')
  writeFileSync(join(EVID, 'migration-dry-run.txt'), `mode=${dry.mode}\nsourceVersion=${dry.sourceVersion} targetVersion=${dry.targetVersion}\n` +
    `bots=${dry.tableCounts.bots} unconsumed(outbox=${dry.unconsumed.mail_outbox.length},jobs=${dry.unconsumed.scheduler_jobs.length},intents=${dry.unconsumed.matter_intents.length}) ` +
    `botLinks=${dry.bindings.botLinks} groupRoomsWithChannel=${dry.bindings.groupRoomsWithChannel} groupRoomsWithoutChannel=${dry.bindings.groupRoomsWithoutChannel.length} ` +
    `automations=${dry.bindings.automations} oldWebhookSubscriptions=${dry.oldWebhookSubscriptions.length} oldScheduleTargets=${dry.oldScheduleTargets.length} worktrees=${dry.worktrees.length}\n` +
    `dryRunDidNotWriteSource=${summary.dry.dryRunDidNotWriteSource}\n`, 'utf8')
  console.log(JSON.stringify({ ok: summary.ok, checks: summary.checks }, null, 2))
} finally {
  rmSync(ROOT, { recursive: true, force: true })
}
if (!summary.ok) process.exit(1)
