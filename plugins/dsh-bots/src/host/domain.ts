/**
 * Durable `dsh_bots` storage domain, version 5.
 *
 * The domain uses `layout: 'per-record'` because worker runs are large,
 * sparse, and individually disposable. The global singleton tracks the
 * monotonic client-visible revision plus Matter event cursor and cleanup
 * progress. Invalid stored records reject the open by default; authoritative
 * data is never silently discarded.
 *
 * v5 (R5): Agent Channel is the group-chat authority and `ctx.schedule` is the
 * schedule authority. `group_rooms` is thinned to a room↔channel mapping plus
 * room policy (`roomId/name/channelId?/memberBotIds?/settings/rev`);
 * `automations` is thinned to rules/associations (`recentRuns` mirror and
 * `webhookSecretHash` removed); `mail_outbox` drops `activityId` and the
 * group-chat digest context and adds `channelId?`; `delivery_slots` and
 * `worker_runs`/`scheduler_jobs` are unchanged; `event_cursors` records the
 * thin automation-event source cursor.
 *
 * #186 closeout: the frozen table declarations (`group_messages`,
 * `group_requests`, `group_matter_links`, `counters`, `worktrees`) are removed
 * without bumping the version. The per-record JSON backend reads only declared
 * table directories, so legacy directories stay on disk untouched as frozen
 * archives; `scripts/migrate-v1.mjs` reads them directly for frozen exports.
 * `bot_shares` stays declared as the unused L3 reservation (§2.1 #20).
 *
 * Write failures carrying the backend `unknown-state` code have an unknown
 * durable outcome: the caller must quarantine further reads and writes, close
 * this handle, reopen the domain, and must not retry the write blindly.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { BOTS_COMPATIBLE_STORAGE_VERSIONS, BOTS_STORAGE_DOMAIN, BOTS_STORAGE_VERSION } from '../shared/constants.ts'

/** Global singleton shared by every plugin-owned table. */
export const dshBotsGlobalSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  matterEventsCursor: z.number().int().nonnegative(),
  lastCleanupAt: z.number().int().nonnegative(),
  /** Epoch ms of the latest v1→v2 migration apply; absent before the first migration. */
  lastMigrationAt: z.number().int().nonnegative().optional(),
})

/** Materialized global singleton type. */
export type DshBotsGlobal = z.infer<typeof dshBotsGlobalSchema>

/** Value served before the first global write. */
export const DSH_BOTS_GLOBAL_INITIAL: DshBotsGlobal = {
  revision: 0,
  matterEventsCursor: 0,
  lastCleanupAt: 0,
}

/** Declare one loose per-record table so later slices can add fields without a v2 migration. */
function looseTable<Shape extends z.ZodRawShape>(shape: Shape) {
  const schema = z.looseObject(shape)
  return domainTable<string, z.infer<typeof schema>>(schema)
}

const groupChainBudgetsSchema = z.looseObject({
  maxTokens: z.number().nonnegative().optional(),
  maxToolCalls: z.number().int().nonnegative().optional(),
  maxCostMicros: z.number().nonnegative().optional(),
})

const groupRoomSettingsSchema = z.looseObject({
  replyMode: z.enum(['mentions', 'all']),
  maxRequestDepth: z.number().int().nonnegative(),
  chainBudgets: groupChainBudgetsSchema.optional(),
})

/** R5 room↔Agent Channel mapping plus room policy (room policy remains Bots-owned). */
const groupRoomSchema = z.looseObject({
  roomId: z.string().min(1),
  name: z.string().min(1),
  memberBotIds: z.array(z.string()).optional(),
  channelId: z.string().optional(),
  settings: groupRoomSettingsSchema.optional(),
  createdBy: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  rev: z.number().int().nonnegative().optional(),
})

const botLaunchSchema = z.looseObject({
  model: z.string().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
})

const whoCanAskEntrySchema = z.looseObject({
  kind: z.enum(['member', 'channel-member', 'group']),
  id: z.string().min(1),
  name: z.string().optional(),
  source: z.enum(['matter', 'manual']).optional(),
})

const botRecordSchema = z.looseObject({
  id: z.string().min(1),
  hostId: z.string().min(1).default('local'),
  name: z.string(),
  folder: z.string(),
  homeDir: z.string(),
  avatar: z.string().nullable().optional(),
  avatarColor: z.string().optional(),
  agentPreset: z.string().min(1).default('matter-bot'),
  launch: botLaunchSchema.optional(),
  permissionMode: z.string().optional(),
  homeSessionId: z.string().optional(),
  /** Legacy pre-v2 Home session id (read-only; never receives deliveries). */
  legacyHomeSessionId: z.string().optional(),
  homeSessionState: z.enum(['ready', 'pending', 'missing']).default('pending'),
  whoCanAsk: z.array(whoCanAskEntrySchema).default([]),
  /** Promoted Matter member id for Bot↔Agent Channel participant binding. */
  matterMemberId: z.string().optional(),
  sidebarOrder: z.number().int().optional(),
  paused: z.boolean().default(false),
  archivedAt: z.number().optional(),
  matters: z.looseObject({
    memberId: z.string().optional(),
    channelIds: z.array(z.string()).optional(),
  }).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  rev: z.number().int().nonnegative(),
})

/**
 * S0 domain declaration: table keys and minimal anchor fields are frozen for v1,
 * while full record schemas and lifecycle logic arrive with S1/S2.
 */
export const dshBotsDomain = defineDomain({
  name: BOTS_STORAGE_DOMAIN,
  version: BOTS_STORAGE_VERSION,
  compatibleVersions: BOTS_COMPATIBLE_STORAGE_VERSIONS,
  layout: 'per-record',
  global: { schema: dshBotsGlobalSchema, initial: DSH_BOTS_GLOBAL_INITIAL },
  tables: {
    bots: domainTable<string, z.infer<typeof botRecordSchema>>(botRecordSchema),
    bot_events: looseTable({
      eventId: z.string(),
      botId: z.string(),
      kind: z.string(),
      at: z.number(),
      actor: z.string().optional(),
      summary: z.string().optional(),
      requestId: z.string().optional(),
      rev: z.number().int().nonnegative().optional(),
    }),
    mail_outbox: looseTable({
      outboxId: z.string().min(1),
      botId: z.string().min(1),
      issueId: z.string().optional(),
      workerRunId: z.string().optional(),
      channelId: z.string().optional(),
      /** `group-mention` is a legacy read-only kind; new rows use the current kinds. */
      kind: z.enum(['wake', 'question-answered', 'matter-event', 'worker-settled', 'group-mention', 'human-directive']).optional(),
      idempotencyKey: z.string().optional(),
      digestItem: z.looseObject({
        displayId: z.string().optional(),
        kind: z.string(),
        fact: z.string().max(4096),
        requiredAction: z.string().max(4096),
        idempotencyKey: z.string(),
        completedSteps: z.array(z.string().max(1024)).optional(),
      }).optional(),
      followUps: z.enum(['steer', 'queue']).optional(),
      sourceEventId: z.string().optional(),
      state: z.enum(['owed', 'inflight', 'sent', 'dead']),
      attempts: z.number().int().nonnegative(),
      nextAttemptAt: z.number().optional(),
      claimedBy: z.string().optional(),
      leaseUntil: z.number().optional(),
      messageId: z.string().optional(),
      sentAt: z.number().optional(),
      lastError: z.string().max(512).optional(),
      replayCount: z.number().int().nonnegative().optional(),
      rev: z.number().int().nonnegative().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    delivery_slots: looseTable({
      botId: z.string().min(1),
      claimedBy: z.string().optional(),
      leaseUntil: z.number().optional(),
      outboxId: z.string().optional(),
      updatedAt: z.number(),
    }),
    /** Worker dispatch queue/lease/retry/budget (§2.2); `issueId` is the ISS join key. */
    scheduler_jobs: looseTable({
      jobId: z.string().min(1),
      kind: z.string().min(1),
      botId: z.string().optional(),
      issueId: z.string().optional(),
      activityId: z.string().optional(),
      workerRunId: z.string().optional(),
      idempotencyKey: z.string().optional(),
      priority: z.number().optional(),
      state: z.enum(['queued', 'leased', 'running', 'waiting', 'done', 'dead', 'canceled']),
      runAt: z.number().optional(),
      dependsOn: z.array(z.string()).optional(),
      attempts: z.number().int().nonnegative(),
      maxAttempts: z.number().int().positive().optional(),
      leaseOwner: z.string().optional(),
      leaseUntil: z.number().optional(),
      lastError: z.string().max(512).optional(),
      payload: z.string().max(4096).optional(),
      replayCount: z.number().int().nonnegative().optional(),
      rev: z.number().int().nonnegative().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    worker_runs: looseTable({
      workerRunId: z.string().min(1),
      /** Matter issue this run executes; the ISS join key (v3 replaced the retired Activity id). */
      issueId: z.string().optional(),
      botId: z.string().min(1),
      hostId: z.string().optional(),
      adapter: z.enum(['dsh-session', 'opencode2', 'claude-acp', 'codex-acp', 'orca-orcad', 'matter-channel']),
      /** §2.2 status; derived from the host-only `dsh-bots-worker` session projection. */
      status: z.enum(['queued', 'starting', 'running', 'waiting', 'succeeded', 'failed', 'canceled', 'dead']).optional(),
      state: z.enum(['queued', 'starting', 'running', 'waiting', 'succeeded', 'failed', 'canceled', 'dead']).optional(),
      sessionId: z.string().optional(),
      worktree: z.string().optional(),
      worktreeAdapter: z.enum(['dsh-worktrees', 'worktree-adapter']).optional(),
      worktreeId: z.string().optional(),
      prUrl: z.string().optional(),
      attempt: z.number().int().nonnegative(),
      maxAttempts: z.number().int().positive().optional(),
      startedAt: z.number().optional(),
      finishedAt: z.number().optional(),
      summary: z.string().optional(),
      error: z.looseObject({
        code: z.string(),
        message: z.string(),
        retryable: z.boolean(),
      }).optional(),
      rev: z.number().int().nonnegative().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    /** R5 mapping + policy only; messages, requests, approvals and usage live in Matter Agent Channel. */
    group_rooms: domainTable<string, z.infer<typeof groupRoomSchema>>(groupRoomSchema),
    /** R5 rules/associations: task and history live in `ctx.schedule`; `scheduleId` is a reference. */
    automations: looseTable({
      automationId: z.string(),
      botId: z.string().optional(),
      issueId: z.string().optional(),
      channelId: z.string().optional(),
      name: z.string().optional(),
      enabled: z.boolean(),
      trigger: z.looseObject({
        kind: z.enum(['schedule', 'webhook']),
        timing: z.unknown().optional(),
        events: z.array(z.string()).optional(),
      }).optional(),
      scheduleId: z.string().optional(),
      targetSessionId: z.string().optional(),
      webhookSubscriptionId: z.string().optional(),
      rev: z.number().int().nonnegative().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    matter_intents: looseTable({
      intentId: z.string(),
      kind: z.string(),
      state: z.enum(['pending', 'confirmed', 'stale', 'failed']),
      attempts: z.number().int().nonnegative(),
      /** Matter issue the intent targets; the only task join key in v3. */
      issueId: z.string().optional(),
      requestId: z.string().optional(),
      /** Stable projection source id (`{sessionId}:{seq}:{index}` or `{workerRunId}:{terminalSeq}`). */
      sourceId: z.string().optional(),
      baseRev: z.number().int().nonnegative().optional(),
      commentId: z.string().optional(),
      payloadSummary: z.string().optional(),
      resultSummary: z.string().optional(),
      errorCode: z.string().optional(),
      errorSummary: z.string().optional(),
      /** Epoch ms before which a retryable intent is not re-attempted. */
      nextAttemptAt: z.number().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    idempotency_keys: looseTable({
      scope: z.string(),
      requestId: z.string(),
      createdAt: z.number(),
      expiresAt: z.number(),
      fingerprint: z.string().optional(),
      result: z.unknown().optional(),
    }),
    bot_links: looseTable({
      linkId: z.string().min(1),
      botId: z.string().min(1),
      issueId: z.string().optional(),
      workerRunId: z.string().optional(),
      sessionId: z.string().optional(),
      channelId: z.string().optional(),
      roomId: z.string().optional(),
      kind: z.string().min(1),
      value: z.string().min(1),
      createdAt: z.number(),
    }),
    event_cursors: domainTable<string, { readonly cursorKey: string; readonly cursor: number; readonly updatedAt: number }>(
      z.looseObject({
        cursorKey: z.string().min(1),
        cursor: z.number().int().nonnegative(),
        updatedAt: z.number(),
      }),
    ),
    /** Unused L3 reservation (§2.1 #20); kept declared, no v1 reader or writer. */
    bot_shares: looseTable({
      shareId: z.string(),
      botId: z.string(),
      createdAt: z.number(),
    }),
  },
})

/** Typed handle for the opened `dsh_bots` domain. */
export type DshBotsDomain = Domain<typeof dshBotsDomain>

/**
 * Whether a caught failure means the durable outcome is unknown.
 * @param error - failure thrown by a domain or storage write.
 * @returns true for the backend `unknown-state` code.
 */
export function isUnknownStateError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { readonly code?: unknown }).code === 'unknown-state'
}

/** Lifecycle handle for the plugin-owned storage domain. */
export interface BotsDomainHost {
  /** Resolves once the domain is open; rejects when opening fails or is cancelled. */
  readonly ready: Promise<DshBotsDomain>
  /** Close the domain once; safe to call before or after `ready` settles. */
  close(): Promise<void>
}

/**
 * Open `dsh_bots` and hold its cleanup on the plugin effect.
 * @param ctx - plugin context providing `storageDomain`.
 * @returns the readiness promise and idempotent close handle.
 */
export function openDshBotsDomain(ctx: Context): BotsDomainHost {
  let closed = false
  let domain: DshBotsDomain | undefined
  let closeTask: Promise<void> | undefined

  let resolveReady!: (value: DshBotsDomain) => void
  let rejectReady!: (reason: unknown) => void
  const ready = new Promise<DshBotsDomain>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // Callers may close the plugin before any Remote call awaits readiness.
  ready.catch(() => undefined)

  const opening = ctx.storageDomain.open(dshBotsDomain)
  opening.then(
    (opened) => {
      if (closed) {
        void opened.close().catch((error: unknown) => {
          ctx.logger.warn('dsh-bots: storage domain closed during open failed to close cleanly', error)
        })
        rejectReady(new Error('dsh-bots: storage domain was closed before open completed'))
        return
      }
      domain = opened
      resolveReady(opened)
    },
    (error: unknown) => {
      rejectReady(error)
    },
  )

  const close = (): Promise<void> => {
    if (closeTask !== undefined) return closeTask
    closed = true
    closeTask = (async () => {
      const opened = domain ?? (await ready.catch(() => undefined))
      if (opened === undefined) return
      try {
        await opened.close()
      } catch (error) {
        ctx.logger.warn('dsh-bots: storage domain close failed', error)
      }
    })()
    return closeTask
  }

  ctx.effect(() => () => close(), 'dsh-bots: storage domain')

  return { ready, close }
}
