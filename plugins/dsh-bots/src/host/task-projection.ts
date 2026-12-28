/**
 * TaskProjection: Bots Host adapter that projects DSH execution facts into
 * Matter ISS Timeline (A1) and keeps only idempotency keys plus a retry outbox.
 *
 * - DSH `todo/write` snapshots become `bots/step` activity rows (one batch per
 *   write sequence; statuses map `pending/active/done`; `blocked` comes only
 *   from worker failure summaries or the optional timeline projection).
 * - Worker terminal results become `bots/report` activity rows capped at
 *   `WORKER_SUMMARY_MAX_BYTES` (4096 UTF-8 bytes).
 *
 * Matter is the only durable home of steps/reports: no second step table is
 * created. `matter_intents` holds the idempotency key (`sourceId`) and retry
 * backoff/dead-letter state. A failed Matter write never blocks Worker
 * settlement or BotWake; `retryPendingIntents()` retries pending intents with
 * exponential backoff and marks exhausted ones failed.
 *
 * Ownership rule: a write is only attempted after the Bot↔issue binding is
 * verified through `bot_links` or a `worker_runs` row; unbound targets are
 * skipped with `issue-not-bound` and never reach Matter.
 *
 * Last-wins read rule: every `todo/write` snapshot is a new `writeSeq` batch
 * (`sourceId` = `{sessionId}:{writeSeq}:{index}`). Readers pick the rows of
 * the maximum `writeSeq` (`seq` in the payload) per `sessionId` for the
 * current list and treat earlier batches as history.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { MatterClientError, type MatterClient, type MatterEventFrame } from './matter-client.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import type { BotsStore } from './store.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import type { WorkerEvidence, WorkerLink } from './worker-types.ts'
import { truncateSummaryBytes } from './text.ts'

/** DSH todo item as delivered by `todo/write` session events. */
export interface TodoItemLike {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed' | string
}

/** Projected step status vocabulary written to Matter. */
export type BotStepStatus = 'pending' | 'active' | 'done' | 'blocked'

/** Projected report status vocabulary written to Matter. */
export type BotReportStatus = 'succeeded' | 'failed' | 'canceled'

/** Intent kinds the projection may record in `matter_intents`. */
export type TimelineIntentKind = 'timeline-step' | 'timeline-report'

/** Persisted retry intent for one timeline projection write. */
export interface ProjectionIntentRecord {
  readonly intentId: string
  readonly kind: TimelineIntentKind | string
  readonly state: 'pending' | 'confirmed' | 'stale' | 'failed'
  readonly attempts: number
  readonly issueId?: string
  readonly requestId?: string
  readonly sourceId?: string
  readonly payloadSummary?: string
  readonly resultSummary?: string
  readonly errorCode?: string
  readonly errorSummary?: string
  readonly nextAttemptAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Input for one `todo/write` observation. */
export interface ObserveTodoWriteInput {
  readonly sessionId: string
  readonly todos: readonly TodoItemLike[]
  /** Session-log sequence of the `todo/write` event; used as the batch writeSeq. */
  readonly seq: number
  readonly turn?: number
  readonly at?: number
  readonly botId?: string
  readonly workerRunId?: string
  readonly issueId?: string
  /** Optional worker failure status that marks steps as blocked. */
  readonly blocked?: boolean
}

/** Input for one worker terminal observation. */
export interface ObserveWorkerTerminalInput {
  readonly workerRunId: string
  readonly botId: string
  readonly issueId?: string
  readonly sessionId?: string
  readonly status: 'succeeded' | 'failed' | 'dead' | 'canceled'
  readonly summary: string
  readonly evidence?: readonly WorkerEvidence[]
  readonly links?: readonly WorkerLink[]
  readonly terminalSeq?: number
  readonly at?: number
}

/** Dependencies of one TaskProjection service. */
export interface TaskProjectionDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly store: BotsStore
  /** Resolves the Matter client bound to the configured Bot credential. */
  readonly getClient: () => Promise<MatterClient>
  /** Whether a Matter backend is configured (projection degrades to no-op otherwise). */
  readonly isConfigured?: () => boolean
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  readonly maxAttempts?: number
  readonly backoffBaseMs?: number
  readonly backoffMaxMs?: number
}

/** Summary of one retry pass. */
export interface ProjectionRetryResult {
  readonly retried: number
  readonly confirmed: number
  readonly failed: number
}

/** Path-safe idempotency key holding one pending intent's replay payload. */
function replayPayloadKey(intentId: string): string {
  return `timeline_payload_${intentId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hashKey(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 20)
}

/** Stable `bot_links` id for one `(botId, kind, value)` triple (matches migration script). */
export function stableLinkId(botId: string, kind: string, value: string): string {
  return `bl_${createHash('sha1').update(`${botId}\u0000${kind}\u0000${value}`).digest('hex').slice(0, 20)}`
}

/** Map DSH todo status onto the projected step status vocabulary. */
export function mapTodoStatus(status: string, blocked = false): BotStepStatus {
  if (blocked) return 'blocked'
  if (status === 'in_progress') return 'active'
  if (status === 'completed') return 'done'
  return 'pending'
}

/** Map a terminal worker state onto the report status vocabulary. */
export function mapReportStatus(status: ObserveWorkerTerminalInput['status']): BotReportStatus {
  if (status === 'succeeded') return 'succeeded'
  if (status === 'canceled') return 'canceled'
  return 'failed'
}

/** Derive the stable activity uid Matter will assign to one timeline row. */
export function timelineUid(event: 'bots/step' | 'bots/report', sourceId: string): string {
  return `${event === 'bots/step' ? 'bots:step' : 'bots:report'}:${sourceId}`
}

/** Derive the deterministic Matter requestId for one timeline row. */
export function timelineRequestId(event: 'bots/step' | 'bots/report', sourceId: string): string {
  return `bot-timeline:${event}:${sourceId}`
}

/**
 * Build the projected step rows for one `todo/write` snapshot batch.
 * @param input - session id, todo snapshot and batch sequence.
 * @returns ordered step payloads (one per todo index).
 */
export function buildStepBatch(input: ObserveTodoWriteInput): Array<{
  readonly requestId: string
  readonly sourceId: string
  readonly payload: Record<string, unknown>
}> {
  const at = input.at ?? Date.now()
  const total = input.todos.length
  const done = input.todos.filter(item => item.status === 'completed').length
  return input.todos.map((item, index) => {
    const sourceId = `${input.sessionId}:${input.seq}:${index}`
    return {
      requestId: timelineRequestId('bots/step', sourceId),
      sourceId,
      payload: {
        sourceKind: 'dsh-todo',
        sourceId,
        content: truncateSummaryBytes(typeof item.content === 'string' ? item.content.trim() : '', 1024),
        status: mapTodoStatus(item.status, input.blocked === true),
        sessionId: input.sessionId,
        ...(input.workerRunId === undefined ? {} : { workerRunId: input.workerRunId }),
        ...(input.turn === undefined ? {} : { turn: input.turn }),
        seq: input.seq,
        index,
        at,
        progress: { done, total },
      },
    }
  })
}

/**
 * Build the projected report payload for one terminal worker run.
 * @param input - worker terminal facts.
 * @returns report source id and payload.
 */
export function buildReportPayload(input: ObserveWorkerTerminalInput): {
  readonly requestId: string
  readonly sourceId: string
  readonly payload: Record<string, unknown>
} {
  const at = input.at ?? Date.now()
  const terminalSeq = input.terminalSeq ?? 1
  const sourceId = `${input.workerRunId}:${String(terminalSeq)}`
  const evidence = (input.evidence ?? []).slice(0, 20).map(item => ({
    kind: item.kind,
    ref: truncateSummaryBytes(item.ref, 512),
    ...(item.note === undefined || item.note.length === 0 ? {} : { note: truncateSummaryBytes(item.note, 1024) }),
  }))
  const links = (input.links ?? []).slice(0, 20).map(item => ({
    kind: item.kind,
    value: truncateSummaryBytes(item.value, 1024),
  }))
  return {
    requestId: timelineRequestId('bots/report', sourceId),
    sourceId,
    payload: {
      sourceKind: 'dsh-report',
      sourceId,
      summary: truncateSummaryBytes(input.summary, 4096),
      status: mapReportStatus(input.status),
      ...(evidence.length === 0 ? {} : { evidence }),
      ...(links.length === 0 ? {} : { links }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      workerRunId: input.workerRunId,
      at,
    },
  }
}

/** Verify a Bot↔issue binding through `bot_links` or a `worker_runs` row. */
export function botOwnsIssue(domain: DshBotsDomain, botId: string, issueId: string): boolean {
  if (!botId || !issueId) return false
  for (const [, row] of domain.table('bot_links').entries()) {
    if (row.botId === botId && row.issueId === issueId) return true
  }
  for (const [, row] of domain.table('worker_runs').entries()) {
    if (row.botId === botId && row.issueId === issueId) return true
  }
  return false
}

/** Resolve the latest issue id bound to a Bot through `bot_links` or its worker runs. */
export function boundIssueForBot(domain: DshBotsDomain, botId: string): string | undefined {
  let best: { readonly at: number; readonly issueId: string } | undefined
  for (const [, row] of domain.table('bot_links').entries()) {
    if (row.botId !== botId || typeof row.issueId !== 'string' || row.issueId.length === 0) continue
    const at = typeof row.createdAt === 'number' ? row.createdAt : 0
    if (best === undefined || at > best.at) best = { at, issueId: row.issueId }
  }
  if (best !== undefined) return best.issueId
  for (const [, row] of domain.table('worker_runs').entries()) {
    if (row.botId !== botId || typeof row.issueId !== 'string' || row.issueId.length === 0) continue
    const at = typeof row.updatedAt === 'number' ? row.updatedAt : 0
    if (best === undefined || at > best.at) best = { at, issueId: row.issueId }
  }
  return best?.issueId
}

/** Ensure one Bot↔issue link exists in `bot_links` (idempotent on `(botId, kind, value)`). */
export async function ensureBotIssueLink(
  domain: DshBotsDomain,
  input: { readonly botId: string; readonly issueId: string; readonly workerRunId?: string; readonly sessionId?: string; readonly at: number },
): Promise<void> {
  const linkId = stableLinkId(input.botId, 'issue', input.issueId)
  if (domain.table('bot_links').get(linkId) !== undefined) return
  await domain.table('bot_links').put(linkId, {
    linkId,
    botId: input.botId,
    issueId: input.issueId,
    ...(input.workerRunId === undefined ? {} : { workerRunId: input.workerRunId }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    kind: 'issue',
    value: input.issueId,
    createdAt: input.at,
  })
}

/** Task timeline projection adapter over the Matter ISS Timeline write entry. */
export class TaskProjection {
  private readonly logger?: BotsLogger
  private retrying: Promise<ProjectionRetryResult> | undefined

  /**
   * @param ctx - owning context for logging fallback.
   * @param deps - domain readiness, clock, config, store, Matter client provider.
   */
  constructor(ctx: Context, private readonly deps: TaskProjectionDeps) {
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
  }

  private configured(): boolean {
    return this.deps.isConfigured?.() ?? true
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const logger = this.logger
    if (logger === undefined) return
    const parts = [`dsh-bots projection ${event}`]
    for (const key of ['kind', 'issueId', 'sourceId', 'workerRunId', 'state', 'code']) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${String(value)}`)
    }
    try {
      if (level === 'warn') logger.warn?.(parts.join(' '))
      else if (level === 'info') logger.info?.(parts.join(' '))
      else logger.debug?.(parts.join(' '))
    } catch {
      // Logging must never fail projection.
    }
  }

  /** Backoff delay before retrying intent attempt `attempts`. */
  private backoffMs(attempts: number): number {
    const base = this.deps.backoffBaseMs ?? 2_000
    const max = this.deps.backoffMaxMs ?? 300_000
    return Math.min(max, base * 2 ** Math.max(0, attempts - 1))
  }

  private maxAttempts(): number {
    return this.deps.maxAttempts ?? 6
  }

  private async openDomain(): Promise<DshBotsDomain | undefined> {
    try {
      return await this.deps.ready
    } catch {
      return undefined
    }
  }

  /** Find one intent row by kind and sourceId. */
  private findIntent(domain: DshBotsDomain, kind: TimelineIntentKind, sourceId: string): ProjectionIntentRecord | undefined {
    for (const [, row] of domain.table('matter_intents').entries()) {
      if (row.kind === kind && row.sourceId === sourceId) return row as unknown as ProjectionIntentRecord
    }
    return undefined
  }

  /** Read one intent row by id (diagnostics and tests). */
  async getIntent(intentId: string): Promise<ProjectionIntentRecord | undefined> {
    const domain = await this.openDomain()
    return domain?.table('matter_intents').get(intentId) as unknown as ProjectionIntentRecord | undefined
  }

  /** List intent rows, optionally filtered by issue/state/kind. */
  async listIntents(filter?: { readonly issueId?: string; readonly state?: ProjectionIntentRecord['state']; readonly kind?: string }): Promise<readonly ProjectionIntentRecord[]> {
    const domain = await this.openDomain()
    if (domain === undefined) return []
    const rows: ProjectionIntentRecord[] = []
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as ProjectionIntentRecord
      if (filter?.issueId !== undefined && record.issueId !== filter.issueId) continue
      if (filter?.state !== undefined && record.state !== filter.state) continue
      if (filter?.kind !== undefined && record.kind !== filter.kind) continue
      rows.push(record)
    }
    rows.sort((left, right) => left.createdAt - right.createdAt || left.intentId.localeCompare(right.intentId))
    return rows
  }

  /**
   * Observe one DSH `todo/write` snapshot and project each step into Matter.
   * Fire-and-forget safe: never throws to the session event dispatch.
   */
  async observeTodoWrite(input: ObserveTodoWriteInput): Promise<void> {
    if (!this.configured()) return
    if (typeof input.sessionId !== 'string' || input.sessionId.length === 0) return
    if (!Number.isFinite(input.seq)) return
    const domain = await this.openDomain()
    if (domain === undefined) return
    const workerOwner = this.workerRunForSession(domain, input.sessionId)
    const botId = input.botId ?? workerOwner?.botId ?? await this.deps.store.botIdForHomeSession(input.sessionId)
    if (botId === undefined) return
    const issueId = input.issueId ?? workerOwner?.issueId ?? await this.resolveIssueForWorkerSession(domain, input.sessionId, botId)
    if (issueId === undefined) return
    const workerRunId = input.workerRunId ?? workerOwner?.workerRunId
    if (!botOwnsIssue(domain, botId, issueId)) {
      this.log('debug', 'skipped', { kind: 'timeline-step', issueId, code: 'issue-not-bound' })
      return
    }
    const batch = buildStepBatch({ ...input, botId, issueId, ...(workerRunId === undefined ? {} : { workerRunId }) })
    for (const item of batch) {
      await this.enqueueAndSend({
        kind: 'timeline-step',
        issueId,
        sourceId: item.sourceId,
        requestId: item.requestId,
        event: 'bots/step',
        payload: item.payload,
        actorId: `dsh:${input.sessionId}`,
        at: input.at ?? this.deps.now(),
      })
    }
  }

  /**
   * Observe one worker terminal result and project a bounded report into Matter.
   * Fire-and-forget safe: never throws to Worker settlement or BotWake.
   */
  async observeWorkerTerminal(input: ObserveWorkerTerminalInput): Promise<void> {
    if (!this.configured()) return
    if (typeof input.workerRunId !== 'string' || input.workerRunId.length === 0) return
    const domain = await this.openDomain()
    if (domain === undefined) return
    const issueId = input.issueId ?? this.issueForWorkerRun(domain, input.workerRunId, input.botId)
    if (issueId === undefined) return
    if (!botOwnsIssue(domain, input.botId, issueId)) {
      this.log('debug', 'skipped', { kind: 'timeline-report', issueId, code: 'issue-not-bound' })
      return
    }
    const built = buildReportPayload(input)
    await this.ensureLink(domain, {
      botId: input.botId,
      issueId,
      workerRunId: input.workerRunId,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      at: input.at ?? this.deps.now(),
    })
    await this.enqueueAndSend({
      kind: 'timeline-report',
      issueId,
      sourceId: built.sourceId,
      requestId: built.requestId,
      event: 'bots/report',
      payload: built.payload,
      actorId: input.sessionId === undefined ? `dsh:${input.workerRunId}` : `dsh:${input.sessionId}`,
      at: input.at ?? this.deps.now(),
    })
  }

  /** Persist an intent if absent and try to deliver it; failures stay pending for retry. */
  private async enqueueAndSend(input: {
    readonly kind: TimelineIntentKind
    readonly issueId: string
    readonly sourceId: string
    readonly requestId: string
    readonly event: 'bots/step' | 'bots/report'
    readonly payload: Record<string, unknown>
    readonly actorId: string
    readonly at: number
  }): Promise<void> {
    const domain = await this.openDomain()
    if (domain === undefined) return
    const now = this.deps.now()
    let intent = this.findIntent(domain, input.kind, input.sourceId)
    if (intent === undefined) {
      intent = {
        intentId: `mi_tl_${hashKey(`${input.kind}:${input.sourceId}`)}`,
        kind: input.kind,
        state: 'pending',
        attempts: 0,
        issueId: input.issueId,
        requestId: input.requestId,
        sourceId: input.sourceId,
        payloadSummary: truncateSummaryBytes(JSON.stringify(input.payload), 512),
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      }
      await this.writeIntent(domain, intent)
      await this.storeReplayPayload(domain, intent, input.payload)
    }
    if (intent.state === 'confirmed') return
    if (intent.state === 'stale' || intent.state === 'failed') return
    if ((intent.nextAttemptAt ?? 0) > now) return
    await this.sendIntent(domain, input, intent)
  }

  private async writeIntent(domain: DshBotsDomain, intent: ProjectionIntentRecord): Promise<void> {
    await domain.table('matter_intents').put(intent.intentId, {
      intentId: intent.intentId,
      kind: intent.kind,
      state: intent.state,
      attempts: intent.attempts,
      ...(intent.issueId === undefined ? {} : { issueId: intent.issueId }),
      ...(intent.requestId === undefined ? {} : { requestId: intent.requestId }),
      ...(intent.sourceId === undefined ? {} : { sourceId: intent.sourceId }),
      ...(intent.payloadSummary === undefined ? {} : { payloadSummary: intent.payloadSummary }),
      ...(intent.resultSummary === undefined ? {} : { resultSummary: intent.resultSummary }),
      ...(intent.errorCode === undefined ? {} : { errorCode: intent.errorCode }),
      ...(intent.errorSummary === undefined ? {} : { errorSummary: intent.errorSummary }),
      ...(intent.nextAttemptAt === undefined ? {} : { nextAttemptAt: intent.nextAttemptAt }),
      createdAt: intent.createdAt,
      updatedAt: intent.updatedAt,
    } as never)
    if (intent.state !== 'pending') {
      // Terminal intents no longer need a replay payload.
      await domain.table('idempotency_keys').delete(replayPayloadKey(intent.intentId))
    }
  }

  /** Persist the bounded request payload for a pending intent so retries can replay it. */
  private async storeReplayPayload(domain: DshBotsDomain, intent: ProjectionIntentRecord, payload: Record<string, unknown>): Promise<void> {
    const now = this.deps.now()
    await domain.table('idempotency_keys').put(replayPayloadKey(intent.intentId), {
      scope: 'timeline_payload',
      requestId: intent.intentId,
      createdAt: now,
      expiresAt: now + 30 * 86_400_000,
      ...(intent.sourceId === undefined ? {} : { fingerprint: intent.sourceId }),
      result: payload,
    })
  }

  private async sendIntent(
    domain: DshBotsDomain,
    input: {
      readonly kind: TimelineIntentKind
      readonly issueId: string
      readonly sourceId: string
      readonly requestId: string
      readonly event: 'bots/step' | 'bots/report'
      readonly payload: Record<string, unknown>
      readonly actorId: string
      readonly at: number
    },
    intent: ProjectionIntentRecord,
  ): Promise<boolean> {
    const now = this.deps.now()
    const attempts = intent.attempts + 1
    const pending: ProjectionIntentRecord = { ...intent, state: 'pending', attempts, updatedAt: now }
    await this.writeIntent(domain, pending)
    let client: MatterClient
    try {
      client = await this.deps.getClient()
    } catch (error) {
      await this.recordFailure(domain, pending, error, input.kind)
      return false
    }
    if (typeof client.appendBotTimeline !== 'function') {
      await this.recordFailure(domain, pending, new MatterClientError('matter/unsupported', 'Matter client does not support appendBotTimeline'), input.kind)
      return false
    }
    try {
      const result = await client.appendBotTimeline({
        requestId: input.requestId,
        issueId: input.issueId,
        sourceKind: input.kind === 'timeline-step' ? 'dsh-todo' : 'dsh-report',
        sourceId: input.sourceId,
        event: input.event,
        actorId: input.actorId,
        at: input.at,
        payload: input.payload,
      })
      const confirmed: ProjectionIntentRecord = {
        ...pending,
        state: 'confirmed',
        resultSummary: `matter:activity:${String(result.seq)}${result.duplicate ? ':duplicate' : ''}`,
        errorCode: undefined,
        errorSummary: undefined,
        nextAttemptAt: undefined,
        updatedAt: this.deps.now(),
      }
      await this.writeIntent(domain, confirmed)
      this.deps.metrics?.increment('task_projection_written', 1, { kind: input.kind })
      this.log('info', 'written', { kind: input.kind, issueId: input.issueId, sourceId: input.sourceId })
      return true
    } catch (error) {
      await this.recordFailure(domain, pending, error, input.kind)
      return false
    }
  }

  private async recordFailure(domain: DshBotsDomain, intent: ProjectionIntentRecord, error: unknown, kind: TimelineIntentKind): Promise<void> {
    const now = this.deps.now()
    const code = error instanceof MatterClientError ? error.code : error instanceof Error ? error.name : 'matter/unknown'
    const summary = truncateSummaryBytes(error instanceof Error ? error.message : String(error), 240)
    const retryable = !(error instanceof MatterClientError) || error.retryable
    const exhausted = intent.attempts >= this.maxAttempts()
    const state: ProjectionIntentRecord['state'] = retryable
      ? (exhausted ? 'failed' : 'pending')
      : (error instanceof MatterClientError && error.code === 'matter/conflict' ? 'stale' : 'failed')
    const next: ProjectionIntentRecord = {
      ...intent,
      state,
      errorCode: code,
      errorSummary: summary,
      ...(state === 'pending' ? { nextAttemptAt: now + this.backoffMs(intent.attempts) } : { nextAttemptAt: undefined }),
      updatedAt: now,
    }
    await this.writeIntent(domain, next)
    this.deps.metrics?.increment(state === 'pending' ? 'task_projection_retry' : 'task_projection_failed', 1, { kind })
    this.log('warn', 'failed', { kind, issueId: intent.issueId, sourceId: intent.sourceId, state, code })
  }

  /**
   * Retry pending intents whose backoff elapsed. Safe to call from the event
   * loop, timers, or tests; concurrent calls share one pass.
   */
  async retryPendingIntents(): Promise<ProjectionRetryResult> {
    if (this.retrying !== undefined) return await this.retrying
    this.retrying = (async () => {
      let retried = 0
      let confirmed = 0
      let failed = 0
      const domain = await this.openDomain()
      if (domain === undefined || !this.configured()) return { retried, confirmed, failed }
      const now = this.deps.now()
      const pending: ProjectionIntentRecord[] = []
      for (const [, row] of domain.table('matter_intents').entries()) {
        const record = row as unknown as ProjectionIntentRecord
        if (record.kind !== 'timeline-step' && record.kind !== 'timeline-report') continue
        if (record.state !== 'pending') continue
        if ((record.nextAttemptAt ?? 0) > now) continue
        pending.push(record)
      }
      pending.sort((left, right) => left.createdAt - right.createdAt || left.intentId.localeCompare(right.intentId))
      for (const intent of pending) {
        if (intent.sourceId === undefined || intent.issueId === undefined || intent.requestId === undefined) continue
        const payload = await this.replayPayload(domain, intent)
        if (payload === undefined) {
          const dead: ProjectionIntentRecord = { ...intent, state: 'failed', errorCode: 'matter/payload-missing', errorSummary: 'intent payload missing; cannot replay', updatedAt: this.deps.now() }
          await this.writeIntent(domain, dead)
          failed += 1
          continue
        }
        retried += 1
        const ok = await this.sendIntent(domain, {
          kind: intent.kind as TimelineIntentKind,
          issueId: intent.issueId,
          sourceId: intent.sourceId,
          requestId: intent.requestId,
          event: intent.kind === 'timeline-step' ? 'bots/step' : 'bots/report',
          payload,
          actorId: payload['sessionId'] === undefined ? `dsh:${intent.issueId}` : `dsh:${String(payload['sessionId'])}`,
          at: typeof payload['at'] === 'number' ? payload['at'] : this.deps.now(),
        }, intent)
        const after = await domain.table('matter_intents').get(intent.intentId) as unknown as ProjectionIntentRecord | undefined
        if (ok || after?.state === 'confirmed') confirmed += 1
        else if (after?.state === 'failed' || after?.state === 'stale') failed += 1
      }
      return { retried, confirmed, failed }
    })()
    try {
      return await this.retrying
    } finally {
      this.retrying = undefined
    }
  }

  /** Rebuild the payload for a pending intent from its persisted replay row. */
  private async replayPayload(domain: DshBotsDomain, intent: ProjectionIntentRecord): Promise<Record<string, unknown> | undefined> {
    const stored = domain.table('idempotency_keys').get(replayPayloadKey(intent.intentId))
    if (stored !== undefined && isRecord(stored.result)) return stored.result as Record<string, unknown>
    // A bounded summary alone is never sent as payload.
    return undefined
  }

  private workerRunForSession(domain: DshBotsDomain, sessionId: string): { readonly botId: string; readonly issueId?: string; readonly workerRunId: string } | undefined {
    let fallback: { readonly botId: string; readonly issueId?: string; readonly workerRunId: string } | undefined
    for (const [, row] of domain.table('worker_runs').entries()) {
      if (row.sessionId !== sessionId) continue
      const entry = {
        botId: String(row.botId),
        ...(typeof row.issueId === 'string' && row.issueId.length > 0 ? { issueId: row.issueId } : {}),
        workerRunId: String(row.workerRunId),
      }
      const state = String(row.state ?? row.status ?? '')
      if (state === 'succeeded' || state === 'failed' || state === 'canceled' || state === 'dead') fallback = fallback ?? entry
      else return entry
    }
    return fallback
  }

  private issueForWorkerRun(domain: DshBotsDomain, workerRunId: string, botId: string): string | undefined {
    const run = domain.table('worker_runs').get(workerRunId)
    if (run !== undefined && typeof run.issueId === 'string' && run.issueId.length > 0) return run.issueId
    return boundIssueForBot(domain, botId)
  }

  private async resolveIssueForWorkerSession(domain: DshBotsDomain, sessionId: string, botId: string): Promise<string | undefined> {
    for (const [, row] of domain.table('worker_runs').entries()) {
      if (row.sessionId === sessionId && typeof row.issueId === 'string' && row.issueId.length > 0) return row.issueId
    }
    return boundIssueForBot(domain, botId)
  }

  private async ensureLink(domain: DshBotsDomain, input: { readonly botId: string; readonly issueId: string; readonly workerRunId?: string; readonly sessionId?: string; readonly at: number }): Promise<void> {
    try {
      await ensureBotIssueLink(domain, input)
    } catch {
      // Link maintenance never blocks the projection attempt.
    }
  }

  /** Handle one Matter event frame through the projection sink (channel frames go to groups). */
  async processFrame(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    void client
    void frame
  }

  /** Retry pending intents (event-loop reset/recover hook). */
  async recover(): Promise<ProjectionRetryResult> {
    return await this.retryPendingIntents()
  }

  /** Reset hook: retries pending intents after an event-cursor reset. */
  async reset(): Promise<ProjectionRetryResult> {
    return await this.retryPendingIntents()
  }
}
