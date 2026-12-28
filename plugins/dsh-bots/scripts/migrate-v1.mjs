#!/usr/bin/env node
/**
 * Matter Bots storage migration v1 → v2 (`dsh_bots` per-record domain).
 *
 * Default is a read-only dry-run: it reads the source tree, reports per-table
 * counts, Bot records needing a new Home session, unconsumed outbox/worker/
 * intent rows, generated `bot_links`, and frozen exports of retired tables.
 * `--apply` first backs up the source tree, then writes only the migrated
 * tables into the target tree (default: same as source), never deletes old
 * table directories, never replays pending items, and is idempotent: repeated
 * runs skip keys already written with a v2 stamp.
 *
 * Usage:
 *   node scripts/migrate-v1.mjs --source <dsh_bots-dir> [--target <dir>]
 *     [--report <dir>] [--backup <dir>] [--apply] [--yes] [--json]
 *     [--create-home-sessions]
 *
 * The script never touches `~/.dsh/profiles`, never starts services, and never
 * resolves or prints credentials. Exit codes: 0 ok, 1 failure, 2 bad usage.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Source/target domain unit name. */
export const DOMAIN_NAME = 'dsh_bots'
/** Accepted source stamps; v1 migrates to v2. */
export const V1 = 1
export const V2 = 2

const OLD_TABLES = [
  'bots', 'bot_events', 'counters', 'activity_sidecar', 'activity_events', 'activity_links',
  'activity_usage', 'mail_outbox', 'delivery_slots', 'scheduler_jobs', 'worker_runs', 'group_rooms',
  'group_messages', 'group_requests', 'group_matter_links', 'automations', 'matter_intents',
  'idempotency_keys', 'worktrees', 'bot_shares',
]

/** Tables migrated into the v2 runtime domain. */
export const MIGRATED_TABLES = ['bots', 'bot_events', 'delivery_slots', 'group_rooms', 'automations', 'matter_intents']
/** New v2 tables generated or reserved. */
export const NEW_TABLES = ['bot_links', 'event_cursors']

const SAFE_KEY_RE = /^[a-zA-Z0-9_-]+$/
const MAX_EXPORT_TEXT = 4096

function truncate(value, max = MAX_EXPORT_TEXT) {
  if (typeof value !== 'string') return value
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

function redactText(text) {
  return String(text ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/(token|secret|password|authorization)\s*[:=]\s*[^\s,;"']+/gi, '$1=<redacted>')
}

function nowMs(clock) {
  return typeof clock === 'number' ? clock : Date.now()
}

function stableLinkId(botId, kind, value) {
  return `bl_${createHash('sha1').update(`${botId}\u0000${kind}\u0000${value}`).digest('hex').slice(0, 20)}`
}

/** Read one per-record document `{version, record}`; returns undefined for foreign/malformed. */
export function parseRecordDocument(text) {
  try {
    const doc = JSON.parse(text)
    if (typeof doc !== 'object' || doc === null) return { error: 'not-object' }
    if (typeof doc.version !== 'number') return { error: 'missing-version' }
    if (!('record' in doc)) return { error: 'missing-record' }
    return { version: doc.version, record: doc.record }
  } catch (error) {
    return { error: `malformed-json:${error instanceof Error ? error.message : String(error)}` }
  }
}

/** Serialize one per-record document stamped with the target version. */
export function serializeRecordDocument(version, record) {
  return `${JSON.stringify({ version, record })}\n`
}

/**
 * Read the per-record unit tree under `dir` (`<dir>/<table>/<key>.json`, `<dir>/global.json`).
 * Reads only directories present on disk and returns raw errors for malformed files.
 */
export function readPerRecordTree(dir) {
  const tables = {}
  const errors = []
  let global
  if (!existsSync(dir)) return { exists: false, tables, global, errors }
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    errors.push({ path: dir, error: `readdir-failed:${error instanceof Error ? error.message : String(error)}` })
    return { exists: true, tables, global, errors }
  }
  for (const entry of entries) {
    if (entry.name === 'global.json' && entry.isFile()) {
      try {
        const parsed = parseRecordDocument(readFileSync(join(dir, entry.name), 'utf8'))
        if (parsed.error !== undefined) errors.push({ path: join(dir, entry.name), error: parsed.error })
        else global = { version: parsed.version, record: parsed.record }
      } catch (error) {
        errors.push({ path: join(dir, entry.name), error: `read-failed:${error instanceof Error ? error.message : String(error)}` })
      }
      continue
    }
    if (!entry.isDirectory()) continue
    if (!SAFE_KEY_RE.test(entry.name)) continue
    const records = {}
    let files = []
    try {
      files = readdirSync(join(dir, entry.name), { withFileTypes: true })
    } catch (error) {
      errors.push({ path: join(dir, entry.name), error: `readdir-failed:${error instanceof Error ? error.message : String(error)}` })
      tables[entry.name] = records
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue
      const key = file.name.slice(0, -'.json'.length)
      if (!SAFE_KEY_RE.test(key)) {
        errors.push({ path: join(dir, entry.name, file.name), error: 'unsafe-key' })
        continue
      }
      const filePath = join(dir, entry.name, file.name)
      try {
        const parsed = parseRecordDocument(readFileSync(filePath, 'utf8'))
        if (parsed.error !== undefined) {
          errors.push({ path: filePath, error: parsed.error })
          continue
        }
        records[key] = { version: parsed.version, record: parsed.record }
      } catch (error) {
        errors.push({ path: filePath, error: `read-failed:${error instanceof Error ? error.message : String(error)}` })
      }
    }
    tables[entry.name] = records
  }
  return { exists: true, tables, global, errors }
}

/** Advance a per-record record's stamp to `version` when it is accepted (v1) and below target. */
function stampForWrite(version) {
  return version === V1 ? V2 : version
}

function isLegacyRecord(entry) {
  return entry !== undefined && entry.version === V1
}

/**
 * Migrate one Bot record from v1 to v2 shape.
 * - `agentPreset` 'matter' → 'matter-bot'
 * - old Home session id is kept and also stored as `legacyHomeSessionId`
 *   (preset-locked, read-only); `homeSessionId` is never rewritten
 * - `matters.memberId` is promoted to `matterMemberId`
 * - legacy `importedFrom` write path is dropped
 */
export function migrateBotRecord(record, clock) {
  const oldPreset = typeof record.agentPreset === 'string' ? record.agentPreset : 'matter-bot'
  const agentPreset = oldPreset === 'matter' ? 'matter-bot' : oldPreset
  const oldHome = typeof record.homeSessionId === 'string' && record.homeSessionId.length > 0
    ? record.homeSessionId
    : undefined
  const legacyFromOld = oldPreset === 'matter' && oldHome !== undefined
  const legacyHomeSessionId = typeof record.legacyHomeSessionId === 'string' && record.legacyHomeSessionId.length > 0
    ? record.legacyHomeSessionId
    : legacyFromOld
      ? oldHome
      : undefined
  const legacy = legacyHomeSessionId !== undefined && (oldPreset === 'matter' || legacyHomeSessionId === oldHome)
  const memberIdFromMatters = typeof record.matters?.memberId === 'string' && record.matters.memberId.length > 0
    ? record.matters.memberId
    : undefined
  const matterMemberId = typeof record.matterMemberId === 'string' && record.matterMemberId.length > 0
    ? record.matterMemberId
    : memberIdFromMatters
  const { importedFrom: _dropped, ...rest } = record
  return {
    ...rest,
    agentPreset,
    ...(legacyHomeSessionId === undefined ? {} : { legacyHomeSessionId }),
    ...(legacy && oldHome !== undefined
      ? { homeSessionId: oldHome, homeSessionState: 'pending' }
      : {}),
    ...(matterMemberId === undefined ? {} : { matterMemberId }),
    updatedAt: clock,
    rev: (typeof record.rev === 'number' ? record.rev : 0) + 1,
  }
}

/** Keep only the v2 automation rule fields; drop run mirrors and secrets. */
export function migrateAutomationRecord(record) {
  const {
    recentRuns: _recentRuns,
    webhookSecretHash: _webhookSecretHash,
    ...rest
  } = record
  return {
    ...rest,
    name: typeof rest.name === 'string' && rest.name.length > 0
      ? rest.name
      : typeof rest.title === 'string' && rest.title.length > 0
        ? rest.title
        : rest.automationId,
  }
}

/** Keep only v2 group room mapping fields (rooms without channelId are exported only). */
export function migrateGroupRoomRecord(record) {
  return {
    roomId: record.roomId,
    name: record.name,
    channelId: record.channelId,
    ...(Array.isArray(record.memberBotIds) ? { memberBotIds: [...record.memberBotIds] } : {}),
    ...(record.settings === undefined ? {} : {
      settings: {
        replyMode: record.settings.replyMode ?? 'mentions',
        maxRequestDepth: record.settings.maxRequestDepth ?? 4,
        ...(record.settings.chainBudgets === undefined ? {} : { chainBudgets: record.settings.chainBudgets }),
      },
    }),
    ...(record.createdBy === undefined ? {} : { createdBy: record.createdBy }),
    ...(record.rev === undefined ? {} : { rev: record.rev }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function collectByState(records, field, states) {
  const counts = {}
  for (const state of states) counts[state] = 0
  for (const entry of Object.values(records)) {
    const value = entry?.record?.[field]
    if (typeof value === 'string') counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

/**
 * Build the v2 records derived from one source tree without touching disk.
 * @param tree - `readPerRecordTree` result.
 * @param options - clock and optional `createHomeSessions`.
 */
export function planMigration(tree, options = {}) {
  const clock = nowMs(options.clock)
  const tables = tree.tables
  const botEntries = tables.bots ?? {}
  const bots = {}
  const botReport = []
  const legacyHomeSessions = []
  for (const [key, entry] of Object.entries(botEntries)) {
    const record = entry.record
    const migrated = migrateBotRecord(record, clock)
    bots[key] = migrated
    const needsNewHome = migrated.legacyHomeSessionId !== undefined
      && (migrated.homeSessionId === undefined || migrated.homeSessionId === migrated.legacyHomeSessionId)
    botReport.push({
      id: record.id ?? key,
      name: record.name ?? '',
      folder: record.folder ?? '',
      oldAgentPreset: record.agentPreset ?? null,
      newAgentPreset: migrated.agentPreset,
      oldHomeSessionId: record.homeSessionId ?? null,
      legacyHomeSessionId: migrated.legacyHomeSessionId ?? null,
      archived: record.archivedAt !== undefined,
      matterMemberId: migrated.matterMemberId ?? null,
      needsNewHome,
    })
    if (migrated.legacyHomeSessionId !== undefined) {
      legacyHomeSessions.push({
        botId: record.id ?? key,
        legacyHomeSessionId: migrated.legacyHomeSessionId,
        reason: 'preset-locked-read-only',
      })
    }
  }

  const botEvents = {}
  for (const [key, entry] of Object.entries(tables.bot_events ?? {})) {
    botEvents[key] = entry.record
  }

  const deliverySlots = {}
  for (const [key, entry] of Object.entries(tables.delivery_slots ?? {})) {
    if (bots[key] === undefined) continue
    // Lease state is never inherited; drop claims and let the new loop claim it.
    deliverySlots[key] = { botId: entry.record.botId ?? key, updatedAt: clock }
  }

  const groupRooms = {}
  const groupRoomsWithoutChannel = []
  for (const [key, entry] of Object.entries(tables.group_rooms ?? {})) {
    const record = entry.record
    if (typeof record.channelId !== 'string' || record.channelId.length === 0) {
      groupRoomsWithoutChannel.push({ roomId: record.roomId ?? key, name: record.name ?? '' })
      continue
    }
    groupRooms[key] = migrateGroupRoomRecord(record)
  }

  const automations = {}
  const oldWebhookSubscriptions = []
  const oldScheduleTargets = []
  const legacySessionSet = new Set(legacyHomeSessions.map(item => item.legacyHomeSessionId))
  for (const [key, entry] of Object.entries(tables.automations ?? {})) {
    const record = entry.record
    automations[key] = migrateAutomationRecord(record)
    if (typeof record.webhookSubscriptionId === 'string' && record.webhookSubscriptionId.length > 0) {
      oldWebhookSubscriptions.push({
        automationId: record.automationId ?? key,
        botId: record.botId ?? null,
        webhookSubscriptionId: record.webhookSubscriptionId,
      })
    }
    if (typeof record.scheduleId === 'string' && record.scheduleId.length > 0) {
      oldScheduleTargets.push({
        automationId: record.automationId ?? key,
        botId: record.botId ?? null,
        scheduleId: record.scheduleId,
        targetSessionId: record.targetSessionId ?? null,
        pointsToLegacyHome: typeof record.targetSessionId === 'string' && legacySessionSet.has(record.targetSessionId),
      })
    }
  }

  const matterIntents = {}
  for (const [key, entry] of Object.entries(tables.matter_intents ?? {})) {
    const record = entry.record
    if (record.state === 'pending') continue // frozen export only; never replayed
    matterIntents[key] = record
  }

  const botLinks = {}
  const addLink = (link) => {
    if (link.botId === undefined || link.botId.length === 0) return
    if (link.kind.length === 0 || link.value.length === 0) return
    const linkId = stableLinkId(link.botId, link.kind, link.value)
    if (botLinks[linkId] !== undefined) return
    botLinks[linkId] = { linkId, createdAt: clock, ...link }
  }
  for (const [key, entry] of Object.entries(tables.activity_sidecar ?? {})) {
    const record = entry.record
    if (typeof record.issueId !== 'string' || record.issueId.length === 0) continue
    addLink({
      botId: record.botId ?? key,
      issueId: record.issueId,
      kind: 'issue',
      value: record.issueId,
      ...(typeof record.activityId === 'string' ? { activityId: record.activityId } : {}),
    })
  }
  for (const [key, entry] of Object.entries(tables.activity_links ?? {})) {
    const record = entry.record
    const sidecar = tables.activity_sidecar?.[record.activityId]?.record
    const issueId = typeof sidecar?.issueId === 'string' && sidecar.issueId.length > 0 ? sidecar.issueId : undefined
    if (issueId === undefined) continue
    const botId = typeof sidecar?.botId === 'string' ? sidecar.botId : undefined
    if (botId === undefined) continue
    addLink({
      botId,
      issueId,
      kind: `activity:${record.kind ?? 'link'}`,
      value: record.value ?? record.linkId ?? key,
    })
  }
  for (const [key, entry] of Object.entries(tables.group_rooms ?? {})) {
    const record = entry.record
    if (typeof record.channelId !== 'string' || record.channelId.length === 0) continue
    for (const memberBotId of record.memberBotIds ?? []) {
      addLink({
        botId: memberBotId,
        roomId: record.roomId ?? key,
        channelId: record.channelId,
        kind: 'channel',
        value: record.channelId,
      })
    }
  }

  return {
    clock,
    bots,
    botEvents,
    deliverySlots,
    groupRooms,
    automations,
    matterIntents,
    botLinks,
    botReport,
    legacyHomeSessions,
    groupRoomsWithoutChannel,
    oldWebhookSubscriptions,
    oldScheduleTargets,
  }
}

/**
 * Build the complete dry-run/apply report (JSON-serializable, redacted).
 */
export function buildReport(sourceDir, targetDir, tree, plan, options = {}) {
  const tables = tree.tables
  const tableCounts = {}
  for (const name of OLD_TABLES) {
    tableCounts[name] = Object.keys(tables[name] ?? {}).length
  }
  const pendingOutbox = []
  for (const [key, entry] of Object.entries(tables.mail_outbox ?? {})) {
    const record = entry.record
    if (record.state === 'owed' || record.state === 'inflight') pendingOutbox.push({ outboxId: record.outboxId ?? key, botId: record.botId, state: record.state })
  }
  const pendingJobs = []
  for (const [key, entry] of Object.entries(tables.scheduler_jobs ?? {})) {
    const record = entry.record
    if (['queued', 'leased', 'running', 'waiting'].includes(record.state)) pendingJobs.push({ jobId: record.jobId ?? key, botId: record.botId, state: record.state })
  }
  const pendingIntents = []
  for (const [key, entry] of Object.entries(tables.matter_intents ?? {})) {
    const record = entry.record
    if (record.state === 'pending') pendingIntents.push({ intentId: record.intentId ?? key, kind: record.kind, state: record.state })
  }
  const worktrees = Object.entries(tables.worktrees ?? {}).map(([key, entry]) => ({
    worktreeId: entry.record.worktreeId ?? key,
    repoId: entry.record.repoId ?? null,
    path: entry.record.path ?? null,
    state: entry.record.state ?? null,
  }))
  return {
    schemaVersion: 1,
    generatedAt: nowMs(options.clock),
    mode: options.apply === true ? 'apply' : 'dry-run',
    sourceDir,
    targetDir,
    domain: DOMAIN_NAME,
    sourceVersion: tree.global?.version ?? (Object.values(tables).some(rows => Object.values(rows).some(e => e.version === V1)) ? V1 : V2),
    targetVersion: V2,
    tableCounts,
    parseErrors: tree.errors,
    bots: plan.botReport,
    legacyHomeSessions: plan.legacyHomeSessions,
    unconsumed: {
      mail_outbox: pendingOutbox,
      scheduler_jobs: pendingJobs,
      matter_intents: pendingIntents,
      note: 'frozen export only; never replayed or imported',
    },
    bindings: {
      botLinks: Object.keys(plan.botLinks).length,
      groupRoomsWithChannel: Object.keys(plan.groupRooms).length,
      groupRoomsWithoutChannel: plan.groupRoomsWithoutChannel,
      automations: Object.keys(plan.automations).length,
      automationTriggers: Object.values(plan.automations).reduce((acc, row) => {
        const kind = row.trigger?.kind ?? 'unknown'
        acc[kind] = (acc[kind] ?? 0) + 1
        return acc
      }, {}),
    },
    oldWebhookSubscriptions: plan.oldWebhookSubscriptions,
    oldWebhookUrls: ['/api/dsh-bots/automations/events'],
    oldScheduleTargets: plan.oldScheduleTargets,
    worktrees,
    createHomeSessions: options.createHomeSessions === true,
    backups: options.backupDir ?? null,
    oldWebhookSubscriptionIds: plan.oldWebhookSubscriptions.map(item => item.webhookSubscriptionId),
    frozenExports: ['activity-export.jsonl', 'groups-export.jsonl', 'automations-export.jsonl', 'outbox-export.jsonl', 'worktrees-export.json', 'migration-report.json'],
  }
}

function jsonl(rows) {
  return rows.map(row => JSON.stringify(row)).join('\n') + (rows.length === 0 ? '' : '\n')
}

/** Write frozen export files for retired tables; never includes bodies/secrets. */
export function writeFrozenExports(reportDir, tree) {
  mkdirSync(reportDir, { recursive: true })
  const tables = tree.tables
  const activityRows = []
  for (const table of ['activity_sidecar', 'activity_events', 'activity_links', 'activity_usage', 'counters']) {
    for (const [key, entry] of Object.entries(tables[table] ?? {})) {
      activityRows.push({ table, key, record: truncateRecord(entry.record) })
    }
  }
  writeFileSync(join(reportDir, 'activity-export.jsonl'), jsonl(activityRows), 'utf8')
  const groupRows = []
  for (const table of ['group_rooms', 'group_messages', 'group_requests', 'group_matter_links']) {
    for (const [key, entry] of Object.entries(tables[table] ?? {})) {
      groupRows.push({ table, key, record: truncateRecord(entry.record) })
    }
  }
  writeFileSync(join(reportDir, 'groups-export.jsonl'), jsonl(groupRows), 'utf8')
  // R5: automations rules migrate with recentRuns/webhookSecretHash removed; the frozen
  // export keeps them (secret hash redacted) for audit, and the report lists old webhook subscriptions.
  const automationRows = []
  for (const [key, entry] of Object.entries(tables.automations ?? {})) {
    automationRows.push({ key, record: truncateRecord(entry.record) })
  }
  writeFileSync(join(reportDir, 'automations-export.jsonl'), jsonl(automationRows), 'utf8')
  const outboxRows = []
  for (const [key, entry] of Object.entries(tables.mail_outbox ?? {})) {
    outboxRows.push({ key, record: truncateRecord(entry.record) })
  }
  writeFileSync(join(reportDir, 'outbox-export.jsonl'), jsonl(outboxRows), 'utf8')
  const worktrees = Object.entries(tables.worktrees ?? {}).map(([key, entry]) => ({
    key,
    ...truncateRecord(entry.record),
  }))
  writeFileSync(join(reportDir, 'worktrees-export.json'), JSON.stringify(worktrees, null, 2) + '\n', 'utf8')
}

function truncateRecord(record) {
  if (typeof record !== 'object' || record === null) return record
  const out = {}
  for (const [key, value] of Object.entries(record)) {
    if (/(secret|token|authorization|password|credential|webhookSecretHash)/i.test(key)) {
      out[key] = '<redacted>'
      continue
    }
    out[key] = typeof value === 'string' ? redactText(truncate(value)) : value
  }
  return out
}

function readTargetRecordVersion(targetDir, table, key) {
  const filePath = join(targetDir, table, `${key}.json`)
  if (!existsSync(filePath)) return undefined
  try {
    const parsed = parseRecordDocument(readFileSync(filePath, 'utf8'))
    return parsed.error === undefined ? parsed.version : undefined
  } catch {
    return undefined
  }
}

function writeRecord(targetDir, table, key, record, options = {}) {
  const filePath = join(targetDir, table, `${key}.json`)
  mkdirSync(dirname(filePath), { recursive: true })
  if (options.skipExistingNew === true && readTargetRecordVersion(targetDir, table, key) === V2) return 'skipped'
  writeFileSync(filePath, serializeRecordDocument(V2, record), 'utf8')
  return 'written'
}

/**
 * Apply the plan to the target tree. Backs up the source first when a backup
 * directory is supplied. Old table directories stay untouched on disk.
 */
export function applyMigration(sourceDir, targetDir, tree, plan, options = {}) {
  if (options.backupDir !== undefined) {
    mkdirSync(dirname(resolve(options.backupDir)), { recursive: true })
    cpSync(sourceDir, options.backupDir, { recursive: true, force: true })
  }
  const stats = { written: 0, skipped: 0, tables: {} }
  const bump = (table, result) => {
    stats.tables[table] ??= { written: 0, skipped: 0 }
    stats.tables[table][result] += 1
    stats[result] += 1
  }
  const write = (table, key, record) => {
    // Existing v2 files are never overwritten: a repeated --apply only fills gaps.
    const existing = readTargetRecordVersion(targetDir, table, key)
    if (existing === V2) {
      bump(table, 'skipped')
      return
    }
    bump(table, writeRecord(targetDir, table, key, record))
  }
  for (const [key, record] of Object.entries(plan.bots)) write('bots', key, record)
  for (const [key, record] of Object.entries(plan.botEvents)) write('bot_events', key, { ...record, eventId: record.eventId ?? key })
  for (const [key, record] of Object.entries(plan.deliverySlots)) write('delivery_slots', key, record)
  for (const [key, record] of Object.entries(plan.groupRooms)) write('group_rooms', key, record)
  for (const [key, record] of Object.entries(plan.automations)) write('automations', key, { ...record, automationId: record.automationId ?? key })
  for (const [key, record] of Object.entries(plan.matterIntents)) write('matter_intents', key, { ...record, intentId: record.intentId ?? key })
  for (const [key, record] of Object.entries(plan.botLinks)) write('bot_links', key, record)

  // Global singleton receives `lastMigrationAt`; existing counters stay.
  const globalPath = join(targetDir, 'global.json')
  let globalRecord = tree.global?.record ?? {}
  if (existsSync(globalPath)) {
    try {
      const parsed = parseRecordDocument(readFileSync(globalPath, 'utf8'))
      if (parsed.error === undefined && typeof parsed.record === 'object' && parsed.record !== null) {
        globalRecord = { ...globalRecord, ...parsed.record }
      }
    } catch {
      // Keep the source-derived global when the target copy is unreadable.
    }
  }
  const nextGlobal = {
    revision: typeof globalRecord.revision === 'number' ? globalRecord.revision : 0,
    matterEventsCursor: typeof globalRecord.matterEventsCursor === 'number' ? globalRecord.matterEventsCursor : 0,
    lastCleanupAt: typeof globalRecord.lastCleanupAt === 'number' ? globalRecord.lastCleanupAt : 0,
    lastMigrationAt: plan.clock,
  }
  mkdirSync(targetDir, { recursive: true })
  writeFileSync(globalPath, serializeRecordDocument(V2, nextGlobal), 'utf8')
  stats.global = 'written'
  return stats
}

/** Parse CLI arguments into options; returns { error } on bad usage. */
export function parseArgs(argv) {
  const options = {
    apply: false,
    yes: false,
    json: false,
    createHomeSessions: false,
    source: undefined,
    target: undefined,
    report: undefined,
    backup: undefined,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`)
      index += 1
      return value
    }
    try {
      if (arg === '--apply') options.apply = true
      else if (arg === '--yes') options.yes = true
      else if (arg === '--json') options.json = true
      else if (arg === '--create-home-sessions') options.createHomeSessions = true
      else if (arg === '--source') options.source = next()
      else if (arg === '--target') options.target = next()
      else if (arg === '--report') options.report = next()
      else if (arg === '--backup') options.backup = next()
      else if (arg === '--help' || arg === '-h') options.help = true
      else return { error: `unknown argument ${arg}` }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (options.help !== true && (options.source === undefined || options.source.length === 0)) {
    return { error: '--source is required' }
  }
  if (options.apply && options.yes !== true && options.target === undefined) {
    return { error: '--apply requires --yes (explicit confirmation) or an explicit --target' }
  }
  return { options }
}

function renderMarkdown(report) {
  const lines = []
  lines.push(`# dsh_bots v1 → v2 migration (${report.mode})`)
  lines.push('')
  lines.push(`- source: \`${report.sourceDir}\``)
  lines.push(`- target: \`${report.targetDir}\``)
  lines.push(`- sourceVersion: ${report.sourceVersion} → targetVersion: ${report.targetVersion}`)
  lines.push(`- parseErrors: ${report.parseErrors.length}`)
  if (report.backups !== null) lines.push(`- backup: \`${report.backups}\``)
  lines.push('')
  lines.push('## Tables')
  lines.push('')
  for (const [name, count] of Object.entries(report.tableCounts)) lines.push(`- ${name}: ${count}`)
  lines.push('')
  lines.push('## Bots')
  lines.push('')
  for (const bot of report.bots) {
    lines.push(`- ${bot.id} (${bot.name}, folder ${bot.folder}): ${bot.oldAgentPreset} → ${bot.newAgentPreset}; needsNewHome=${bot.needsNewHome}; legacy=${bot.legacyHomeSessionId ?? '-'}`)
  }
  lines.push('')
  lines.push('## Unconsumed (frozen export, not replayed)')
  lines.push('')
  lines.push(`- mail_outbox owed/inflight: ${report.unconsumed.mail_outbox.length}`)
  lines.push(`- scheduler_jobs queued/leased/running/waiting: ${report.unconsumed.scheduler_jobs.length}`)
  lines.push(`- matter_intents pending: ${report.unconsumed.matter_intents.length}`)
  lines.push('')
  lines.push('## Bindings')
  lines.push('')
  lines.push(`- bot_links generated: ${report.bindings.botLinks}`)
  lines.push(`- group_rooms with channelId: ${report.bindings.groupRoomsWithChannel}`)
  lines.push(`- group_rooms without channelId: ${report.bindings.groupRoomsWithoutChannel.length}`)
  lines.push(`- automations rules: ${report.bindings.automations} (${JSON.stringify(report.bindings.automationTriggers)})`)
  lines.push(`- old webhook subscriptions: ${report.oldWebhookSubscriptions.length} (${report.oldWebhookSubscriptionIds.join(', ') || '-'})`)
  lines.push(`- old schedule targets: ${report.oldScheduleTargets.length}`)
  lines.push(`- worktrees: ${report.worktrees.length}`)
  lines.push('')
  return lines.join('\n')
}

/** Run the CLI; returns the process exit code. */
export function main(argv = process.argv.slice(2), opts = {}) {
  const parsed = parseArgs(argv)
  if (parsed.error !== undefined) {
    console.error(`migrate-v1: ${parsed.error}`)
    return 2
  }
  const options = parsed.options
  if (options.help === true) {
    console.log('usage: migrate-v1.mjs --source <dsh_bots-dir> [--target <dir>] [--report <dir>] [--backup <dir>] [--apply --yes] [--json]')
    return 0
  }
  const sourceDir = resolve(options.source)
  const targetDir = resolve(options.target ?? options.source)
  const reportDir = options.report === undefined ? undefined : resolve(options.report)
  const clock = typeof opts.clock === 'number' ? opts.clock : Date.now()
  if (!existsSync(sourceDir)) {
    console.error(`migrate-v1: source does not exist: ${sourceDir}`)
    return 1
  }
  const tree = readPerRecordTree(sourceDir)
  const plan = planMigration(tree, { clock, createHomeSessions: options.createHomeSessions })
  const backupDir = options.backup === undefined
    ? undefined
    : resolve(options.backup)
  const report = buildReport(sourceDir, targetDir, tree, plan, {
    clock,
    apply: options.apply,
    backupDir,
    createHomeSessions: options.createHomeSessions,
  })
  if (options.apply) {
    report.applyStats = applyMigration(sourceDir, targetDir, tree, plan, { backupDir })
  }
  if (reportDir !== undefined) {
    writeFrozenExports(reportDir, tree)
    writeFileSync(join(reportDir, 'migration-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
    writeFileSync(join(reportDir, 'migration-report.md'), renderMarkdown(report), 'utf8')
  }
  if (options.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } else {
    process.stdout.write(renderMarkdown(report))
    if (options.apply) process.stdout.write(`\napplyStats: ${JSON.stringify(report.applyStats)}\n`)
  }
  return 0
}

const isDirectRun = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isDirectRun) {
  process.exitCode = main()
}

export { relative as relativePath }
