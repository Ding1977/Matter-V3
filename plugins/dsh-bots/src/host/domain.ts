/**
 * Durable `dsh_bots` storage domain, version 1.
 *
 * The domain uses `layout: 'per-record'` because Activity events, messages,
 * and worker runs are large, sparse, and individually disposable. The global
 * singleton tracks the monotonic client-visible revision plus Matter event
 * cursor and cleanup progress. Invalid stored records reject the open by
 * default; authoritative data is never silently discarded.
 *
 * Write failures carrying the backend `unknown-state` code have an unknown
 * durable outcome: the caller must quarantine further reads and writes, close
 * this handle, reopen the domain, and must not retry the write blindly.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { BOTS_STORAGE_DOMAIN, BOTS_STORAGE_VERSION } from '../shared/constants.ts'

/** Global singleton shared by every plugin-owned table. */
export const dshBotsGlobalSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  matterEventsCursor: z.number().int().nonnegative(),
  lastCleanupAt: z.number().int().nonnegative(),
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

const activityStatusSchema = z.enum([
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
  'duplicate',
])

/** Blocking sub-state shared by storage rows and wire DTOs. */
export const activityBlockerSchema = z.looseObject({
  kind: z.enum(['human', 'external']),
  question: z.string().optional(),
  options: z.array(z.string()).optional(),
  reason: z.string().optional(),
  wakeRef: z.string().optional(),
  askEventId: z.string().optional(),
  since: z.number(),
})

const activitySidecarSchema = z.looseObject({
  activityId: z.string().min(1),
  ownerSessionId: z.string().min(1),
  treeId: z.string().optional(),
  rootTaskId: z.string().optional(),
  number: z.number().int().positive().optional(),
  botId: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  priority: z.union([z.string(), z.number()]).optional(),
  source: z.enum(['timeline', 'adopt', 'promote', 'orca']),
  status: activityStatusSchema,
  issueId: z.string().optional(),
  matterRev: z.number().int().nonnegative().optional(),
  statusConfirmedAt: z.number().optional(),
  matterStale: z.boolean().optional(),
  matterBindingState: z.enum(['active', 'trashed']).optional(),
  questionCommentId: z.string().optional(),
  questionCommentAuthorId: z.string().optional(),
  matterSupersededAt: z.number().optional(),
  blocker: activityBlockerSchema.nullable(),
  snoozeUntil: z.number().optional(),
  budget: z.looseObject({
    maxTokens: z.number().optional(),
    maxCostMicros: z.number().optional(),
  }).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  rev: z.number().int().nonnegative(),
})

const activityEventKindSchema = z.enum([
  'activity/registered',
  'activity/transition',
  'activity/blocker-set',
  'activity/blocker-cleared',
  'activity/settled',
  'activity/promoted',
  'activity/adopted',
  'activity/linked',
  'activity/unlinked',
  'activity/wake-owed',
  'activity/wake-sent',
  'activity/wake-dead',
  'activity/budget-exceeded',
  'activity/note',
  'activity/reconciled',
  'worker/started',
  'worker/settled',
  'worker/failed',
  'worker/dead',
  'matter/status-observed',
  'matter/comment-observed',
])

const activityEventSchema = z.looseObject({
  eventId: z.string().min(1),
  // Internal per-activity append ordinal; breaks same-millisecond timestamp ties.
  seq: z.number().int().positive().optional(),
  activityId: z.string().optional(),
  botId: z.string().min(1),
  at: z.number(),
  kind: activityEventKindSchema,
  actor: z.looseObject({
    kind: z.enum(['owner', 'bot', 'system', 'external']),
    id: z.string().optional(),
  }),
  requestId: z.string().optional(),
  baseRev: z.number().int().nonnegative().optional(),
  rev: z.number().int().nonnegative().optional(),
  /** Bounded summary text; never full bodies, transcripts, or tool arguments. */
  summary: z.string().max(4096),
  mail: z.enum(['none', 'owed', 'sent']),
  mailAttempts: z.number().int().nonnegative().optional(),
})

const activityLinkSchema = z.looseObject({
  linkId: z.string().min(1),
  // Internal per-activity creation ordinal; breaks same-millisecond timestamp ties.
  seq: z.number().int().positive().optional(),
  activityId: z.string().min(1),
  kind: z.enum(['dispatch', 'pr', 'dsp', 'apr', 'url', 'file', 'automation']),
  value: z.string().min(1),
  label: z.string().optional(),
  createdAt: z.number(),
  createdBy: z.string().min(1),
})

const activityUsageSchema = z.looseObject({
  usageId: z.string().min(1),
  activityId: z.string().optional(),
  botId: z.string().min(1),
  sessionId: z.string().optional(),
  workerRunId: z.string().optional(),
  turnId: z.string().optional(),
  at: z.number(),
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  reasoning: z.number().nonnegative().optional(),
  cacheRead: z.number().nonnegative(),
  cacheWrite: z.number().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  costMicros: z.number().nonnegative().optional(),
  currency: z.string().optional(),
})

const counterSchema = z.looseObject({
  name: z.string().optional(),
  value: z.number().int().nonnegative(),
  updatedAt: z.number().optional(),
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
  agentPreset: z.string().min(1).default('matter'),
  launch: botLaunchSchema.optional(),
  permissionMode: z.string().optional(),
  homeSessionId: z.string().optional(),
  homeSessionState: z.enum(['ready', 'pending', 'missing']).default('pending'),
  whoCanAsk: z.array(whoCanAskEntrySchema).default([]),
  sidebarOrder: z.number().int().optional(),
  paused: z.boolean().default(false),
  archivedAt: z.number().optional(),
  matters: z.looseObject({
    memberId: z.string().optional(),
    channelIds: z.array(z.string()).optional(),
  }).optional(),
  importedFrom: z.object({
    kind: z.literal('orca'),
    path: z.string(),
    at: z.number(),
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
    counters: domainTable<string, z.infer<typeof counterSchema>>(counterSchema),
    activity_sidecar: domainTable<string, z.infer<typeof activitySidecarSchema>>(activitySidecarSchema),
    activity_events: domainTable<string, z.infer<typeof activityEventSchema>>(activityEventSchema),
    activity_links: domainTable<string, z.infer<typeof activityLinkSchema>>(activityLinkSchema),
    activity_usage: domainTable<string, z.infer<typeof activityUsageSchema>>(activityUsageSchema),
    mail_outbox: looseTable({
      outboxId: z.string().min(1),
      botId: z.string().min(1),
      activityId: z.string().optional(),
      kind: z.enum(['wake', 'question-answered', 'matter-event', 'worker-settled', 'group-mention', 'human-directive']).optional(),
      idempotencyKey: z.string().optional(),
      digestItem: z.looseObject({
        activityId: z.string().optional(),
        displayId: z.string().optional(),
        kind: z.string(),
        fact: z.string().max(4096),
        requiredAction: z.string().max(4096),
        idempotencyKey: z.string(),
        completedSteps: z.array(z.string().max(1024)).optional(),
      }).optional(),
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
    scheduler_jobs: looseTable({
      jobId: z.string().min(1),
      kind: z.string().min(1),
      botId: z.string().optional(),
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
      workerRunId: z.string(),
      activityId: z.string(),
      botId: z.string(),
      adapter: z.enum(['dsh-session', 'opencode2', 'claude-acp', 'codex-acp', 'orca-orcad', 'matter-channel']),
      status: z.enum(['queued', 'starting', 'running', 'waiting', 'succeeded', 'failed', 'canceled', 'dead']).optional(),
      state: z.enum(['queued', 'starting', 'running', 'waiting', 'succeeded', 'failed', 'canceled', 'dead']).optional(),
      attempt: z.number().int().nonnegative(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    group_rooms: looseTable({
      roomId: z.string(),
      name: z.string(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    group_messages: looseTable({
      messageId: z.string(),
      roomId: z.string(),
      seq: z.number().int().nonnegative(),
      senderId: z.string(),
      createdAt: z.number(),
    }),
    group_requests: looseTable({
      requestId: z.string(),
      roomId: z.string(),
      kind: z.string(),
      state: z.string(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    group_matter_links: looseTable({
      linkId: z.string(),
      roomId: z.string(),
      createdAt: z.number(),
    }),
    automations: looseTable({
      automationId: z.string(),
      botId: z.string().optional(),
      name: z.string().optional(),
      title: z.string().optional(),
      prompt: z.string().optional(),
      enabled: z.boolean(),
      trigger: z.looseObject({
        kind: z.enum(['schedule', 'webhook']),
        timing: z.unknown().optional(),
        events: z.array(z.string()).optional(),
      }).optional(),
      scheduleId: z.string().optional(),
      targetSessionId: z.string().optional(),
      activityId: z.string().optional(),
      webhookSubscriptionId: z.string().optional(),
      webhookSecretHash: z.string().optional(),
      recentRuns: z.array(z.unknown()).optional(),
      rev: z.number().int().nonnegative().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    matter_intents: looseTable({
      intentId: z.string(),
      kind: z.string(),
      state: z.enum(['pending', 'confirmed', 'stale', 'failed']),
      attempts: z.number().int().nonnegative(),
      activityId: z.string().optional(),
      issueId: z.string().optional(),
      requestId: z.string().optional(),
      baseRev: z.number().int().nonnegative().optional(),
      askEventId: z.string().optional(),
      commentId: z.string().optional(),
      payloadSummary: z.string().optional(),
      resultSummary: z.string().optional(),
      errorCode: z.string().optional(),
      errorSummary: z.string().optional(),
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
    worktrees: looseTable({
      worktreeId: z.string(),
      repoId: z.string(),
      path: z.string(),
      state: z.enum(['active', 'removed']).optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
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
