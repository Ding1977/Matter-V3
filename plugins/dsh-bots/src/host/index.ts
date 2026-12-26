/**
 * `@matter/dsh-bots` Host plugin entry.
 *
 * Owns the `dsh_bots` v1 storage domain, BotRegistry, Activity sidecar/event/
 * link/counter/usage services, the guarded Activity transition writer, the
 * timeline-root lazy registrar, the host-only `dsh-bots-usage` projection,
 * the `dshBots` Remote facade, coordinator Activity tools, and optional
 * service degradation.
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  BOTS_ACTIVITY_SERVICE,
  BOTS_AUTOMATIONS_SERVICE,
  BOTS_GROUPS_SERVICE,
  BOTS_MATTER_SERVICE,
  BOTS_METRICS_SERVICE,
  BOTS_SCHEDULER_SERVICE,
  BOTS_TRANSITION_SERVICE,
  BOTS_WAKE_SERVICE,
  BOTS_WORKERS_SERVICE,
  BOTS_WORKTREE_SERVICE,
} from '../shared/constants.ts'
import { BotActivity } from './activity.ts'
import { Config } from './config.ts'
import type { Config as BotsConfig } from './config.ts'
import { BotAutomations, installAutomationWebhookRoute } from './automations.ts'
import { resolveCredentialRef } from './credentials.ts'
import { openDshBotsDomain } from './domain.ts'
import { createGroupTools, installGroupTools } from './group-tools.ts'
import { BotGroups } from './groups.ts'
import { MatterChannelAdapter } from './matter-channel-adapter.ts'
import { OrcaAdapter } from './orca-adapter.ts'
import { getHostService } from './home-session.ts'
import { TimelineExecutionReader } from './execution.ts'
import { BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { ActivityRegistrar } from './registrar.ts'
import { BotAdminService } from './remote.ts'
import { createMatterBotProjection, MATTER_BOT_PROJECTION_SERVICE, BotRegistry } from './registry.ts'
import { BotScheduler } from './scheduler.ts'
import { REQUIRED_SERVICES, watchOptionalServices } from './services.ts'
import { BotMatter } from './matter.ts'
import { createActivityTools, installActivityTools } from './tools.ts'
import { BotTransition } from './transition.ts'
import { DshBotsUsageCollector, registerDshBotsUsageProjection } from './usage.ts'
import { BotWake } from './wake.ts'
import { WorkerRuns } from './worker.ts'
import { DshAdapter } from './worker-dsh.ts'
import { ExternalCliAdapter } from './worker-cli.ts'
import { createWorkerTools, installWorkerTools } from './worker-tools.ts'
import type { WorkerAdapter, WorkerAdapterKind } from './worker-types.ts'
import { WorktreeManager } from './worktree.ts'

/** Cordis plugin label and bundle patch row id. */
export const name = 'dsh-bots'

/** Services required before the plugin mounts. */
export const inject = REQUIRED_SERVICES

export { Config }
export type { BotsConfig }
export { BotAdminService } from './remote.ts'
export { BotRegistry, createMatterBotProjection, MATTER_BOT_PROJECTION_SERVICE } from './registry.ts'
export type { BotRecord, MatterBotProjection, WhoCanAskEntry } from './registry.ts'
export { BotActivity, displayIdOf, boardColumnOf, ACTIVITY_LINK_KINDS } from './activity.ts'
export type {
  ActivityActor,
  ActivityEventKind,
  ActivityEventRecord,
  ActivityLinkKind,
  ActivityLinkRecord,
  ActivitySidecarRecord,
  ActivitySource,
  ActivityUsageRecord,
} from './activity.ts'
export { BotTransition, isLegalActivityCombination, isLegalStatusBlockerCombination } from './transition.ts'
export { BotMatter } from './matter.ts'
export type {
  AdoptIssueInput,
  BotMatterDeps,
  MatterIntentKind,
  MatterIntentRecord,
  MatterIntentState,
  PromoteActivityInput,
} from './matter.ts'
export {
  HttpMatterClient,
  MatterClientError,
  matterFrameFromSseBlock,
  normalizeMatterBaseUrl,
  parseMatterSseBlock,
} from './matter-client.ts'
export type {
  MatterClient,
  MatterClientErrorCode,
  MatterCommentView,
  MatterCreateCommentInput,
  MatterCreateIssueInput,
  MatterEventFrame,
  MatterFollowInput,
  MatterHttpClientOptions,
  MatterIssueLinkView,
  MatterIssueView,
  MatterPollResult,
  MatterSetStatusInput,
} from './matter-client.ts'
export {
  MATTER_RECONNECT_BASE_MS,
  MATTER_RECONNECT_JITTER_RATIO,
  MATTER_RECONNECT_MAX_MS,
  MatterEventConsumer,
  matterReconnectDelayMs,
} from './matter-events.ts'
export type {
  MatterEventConsumerDeps,
  MatterEventConsumerMode,
  MatterEventSink,
  MatterEventTimers,
} from './matter-events.ts'
export type {
  ActivityAskCommand,
  ActivityBlockerInput,
  ActivitySettleCommand,
  ActivityTransitionCommand,
  ActivityWaitCommand,
} from './transition.ts'
export { TimelineExecutionReader, deriveExecution, extractTimelineRoots } from './execution.ts'
export { ActivityRegistrar } from './registrar.ts'
export { SerialQueue } from './queue.ts'
export { BotWake, buildWakeDigest, normalizeIdempotencyKey, normalizeWakeDigestItem, outboxDto, wakeDigestItemFromEvent } from './wake.ts'
export type {
  BotWakeDeps,
  BuiltWakeDigest,
  DeliverySlotRecord,
  WakeDigestEntry,
  WakeEnqueueInput,
  WakeOutboxRecord,
  WakeTimers,
} from './wake.ts'
export { BotScheduler, SchedulerJobError, SCHEDULER_JOB_KINDS, SCHEDULER_JOB_STATES } from './scheduler.ts'
export type {
  BotSchedulerDeps,
  BudgetState,
  SchedulerJobContext,
  SchedulerJobHandler,
  SchedulerJobKind,
  SchedulerJobRecord,
  SchedulerJobState,
  SchedulerTimers,
  SubmitJobInput,
} from './scheduler.ts'
export { WorkerRuns, WorkerRunError, workerRunDto } from './worker.ts'
export type { StartWorkerRunInput, WorkerRunRecord, WorkerRunsDeps } from './worker.ts'
export { DshAdapter } from './worker-dsh.ts'
export type { DshAdapterDeps } from './worker-dsh.ts'
export {
  ExternalCliAdapter,
  DEFAULT_COMMAND_BY_ADAPTER,
  FORBIDDEN_CLI_FLAGS,
  MINIMAL_ENV_KEYS,
  PROVIDER_NAME_BY_ADAPTER,
  allowsAutoApprove,
  buildCliArgv,
  buildMinimalCliEnv,
  classifyCliFailure,
  formatModelFlag,
  parseCliOutput,
  resolveExecutable,
  safeClaudePermissionMode,
} from './worker-cli.ts'
export type { CliAdapterDeps, ExternalCliAdapterKind } from './worker-cli.ts'
export { MatterChannelAdapter, extractResultReferences, workerResultFromHandoff } from './matter-channel-adapter.ts'
export type { MatterChannelAdapterDeps, MatterChannelAdapterOptions } from './matter-channel-adapter.ts'
export {
  HttpMatterChannelClient,
  type MatterCancelHandoffInput,
  type MatterChannelApprovalView,
  type MatterChannelClient,
  type MatterChannelDetailView,
  type MatterChannelHttpClientOptions,
  type MatterChannelMessageView,
  type MatterChannelUsageView,
  type MatterHandoffStatus,
  type MatterHandoffView,
  type MatterReadMessagesInput,
  type MatterReadMessagesResult,
  type MatterRequestHandoffInput,
  type MatterRequestHandoffResult,
  type MatterRetryHandoffInput,
} from './matter-channel-client.ts'
export { OrcaAdapter, lastAssistantText } from './orca-adapter.ts'
export type { OrcaAdapterDeps } from './orca-adapter.ts'
export {
  HttpOrcadTransport,
  OrcadRpcError,
  WebSocketOrcadTransport,
  normalizeOrcadRpcUrl,
  normalizeOrcadWsUrl,
  orcadErrorRetryable,
  type HttpOrcadTransportOptions,
  type OrcadRpcCallOptions,
  type OrcadRpcTransport,
  type WebSocketOrcadTransportOptions,
} from './orcad-rpc.ts'
export { BotAutomations, installAutomationWebhookRoute } from './automations.ts'
export type {
  AutomationBotView,
  AutomationRecord,
  AutomationRunRecord,
  AutomationTriggerRecord,
  BotAutomationsDeps,
  ScheduleServiceLike,
} from './automations.ts'
export { resolveCredentialRef } from './credentials.ts'
export { WorktreeManager, WorktreeError, parseWorktreePorcelain } from './worktree.ts'
export type {
  CreateWorktreeRequest,
  RemoveWorktreeRequest,
  WorktreeInfo,
  WorktreeManagerDeps,
  WorktreePreflight,
} from './worktree.ts'
export {
  WORKER_ADAPTER_KINDS,
  IMPLEMENTED_WORKER_ADAPTERS,
  WORKER_STATES,
  TERMINAL_WORKER_STATES,
  WORKER_ERROR_CODES,
  WORKER_GOAL_MAX_BYTES,
  WORKER_INSTRUCTIONS_MAX_BYTES,
  WORKER_ACCEPTANCE_MAX_BYTES,
  WORKER_PROMPT_MAX_BYTES,
  WORKER_SUMMARY_MAX_BYTES,
  WorkerFailure,
  buildWorkerTaskPrompt,
  isTerminalWorkerState,
  normalizeWorkerResult,
  toWorkerErrorInfo,
} from './worker-types.ts'
export type {
  WorkerAdapter,
  WorkerAdapterKind,
  WorkerAdapterStartContext,
  WorkerBudgets,
  WorkerDetectResult,
  WorkerErrorInfo,
  WorkerEvidence,
  WorkerHandle,
  WorkerLink,
  WorkerModelSpec,
  WorkerPermissionSnapshot,
  WorkerResult,
  WorkerSpec,
  WorkerState,
  WorkerStatus,
} from './worker-types.ts'
export { WORKER_TOOL_NAMES, createWorkerTools, installWorkerTools } from './worker-tools.ts'
export type { WorkerToolDeps } from './worker-tools.ts'
export { BotsMetrics } from './metrics.ts'
export type { BotsLogger } from './metrics.ts'
export {
  BotGroups,
  GROUP_EXCERPT_AFTER_CHARS,
  GROUP_EXCERPT_BEFORE_CHARS,
  GROUP_MESSAGE_MAX_BYTES,
  GROUP_REQUEST_MAX_DEPTH,
  GROUP_REQUEST_MAX_RETRIES,
  GROUP_REQUEST_SEND_TIMEOUT_MS,
  buildBoundedMentionExcerpt,
  groupCounterStorageKey,
  isQuietGroupReply,
  parseGroupMentions,
} from './groups.ts'
export type {
  BoundedMentionExcerpt,
  BotGroupsDeps,
  CreateGroupRoomInput,
  GroupAmbiguousMention,
  GroupMatterOutboundResult,
  GroupMentionMember,
  IngestInboundInput,
  ParsedGroupMentions,
  RequestBotInput,
  SendGroupMessageInput,
  UpdateGroupRoomInput,
} from './groups.ts'
export { GROUP_TOOL_NAMES, createGroupTools, installGroupTools } from './group-tools.ts'
export type { GroupToolDeps } from './group-tools.ts'
export {
  BOT_TO_BOT_HOP_LIMIT,
  LOOP_GUARD_BASELINE,
  QUIET_REPLY_MARKER,
  isBotHopLimitExceeded,
  isQuietReply,
} from './guardrails.ts'
export {
  RETRY_BACKOFF_MS,
  RETRY_JITTER_RATIO,
  classifyFailure,
  isSubagentOwnershipError,
  retryBackoffBaseMs,
  retryBackoffMs,
} from './retry.ts'
export type { BackoffOptions, FailureClassification } from './retry.ts'
export {
  ACTIVITY_TOOL_NAMES,
  createActivityTools,
  installActivityTools,
  isMatterPresetAgent,
} from './tools.ts'
export {
  BOTS_USAGE_PROJECTION_KEY,
  BOTS_USAGE_STATE_VERSION,
  DshBotsUsageCollector,
  applyDshBotsUsage,
  createDshBotsUsageProjection,
  dshBotsUsageStateSchema,
  registerDshBotsUsageProjection,
} from './usage.ts'
export type { DshBotsUsageState } from './usage.ts'
export { dshBotsDomain, isUnknownStateError } from './domain.ts'
export { BOT_ERROR_CODES } from '../shared/error-codes.ts'
export type { BotErrorCode } from '../shared/error-codes.ts'
export {
  BOTS_ACTIVITY_SERVICE,
  BOTS_AUTOMATIONS_SERVICE,
  BOTS_CHANGED_EVENT,
  BOTS_GROUPS_SERVICE,
  BOTS_MATTER_SERVICE,
  BOTS_METRICS_SERVICE,
  BOTS_PACKAGE_NAME,
  BOTS_PLUGIN_NAME,
  BOTS_PRESET_ID,
  BOTS_REMOTE_NAMESPACE,
  BOTS_SCHEDULER_SERVICE,
  BOTS_STORAGE_DOMAIN,
  BOTS_STORAGE_VERSION,
  BOTS_TRANSITION_SERVICE,
  BOTS_WAKE_SERVICE,
  BOTS_WORKERS_SERVICE,
  BOTS_WORKTREE_SERVICE,
  BOTS_WORKER_PRESET_ID,
} from '../shared/constants.ts'

interface WorkerAdapterHostDeps {
  readonly botPermission: (botId: string) => Promise<string | undefined>
  readonly readUsageState: (sessionId: string) => Promise<{ readonly turns: number; readonly lastAssistantText?: string } | undefined>
  readonly resolveParentAgent: (botId: string) => Promise<unknown>
  readonly activity: BotActivity
  readonly now: () => number
}

function createWorkerAdapters(ctx: Context, config: BotsConfig, deps: WorkerAdapterHostDeps): Map<WorkerAdapterKind, WorkerAdapter> {
  const map = new Map<WorkerAdapterKind, WorkerAdapter>()
  map.set('dsh-session', new DshAdapter({
    ctx,
    config,
    botPermission: deps.botPermission,
    readUsageState: deps.readUsageState,
  }))
  for (const kind of ['opencode2', 'claude-acp', 'codex-acp'] as const) {
    map.set(kind, new ExternalCliAdapter({
      ctx,
      config,
      kind,
      resolveParentAgent: deps.resolveParentAgent,
    }))
  }
  map.set('matter-channel', new MatterChannelAdapter({
    ctx,
    kind: 'matter-channel',
    options: {
      channelId: config.matter.channelId,
      assigneeId: config.matter.assigneeId,
      baseUrl: config.matter.baseUrl ?? '',
      credentialRef: config.matter.credentialRef,
      pollMs: config.matter.channelPollMs,
      requestTimeoutMs: config.orca.requestTimeoutMs,
    },
    resolveCredential: async ref => await resolveCredentialRef(ctx, ref),
    activity: deps.activity,
    now: deps.now,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  }))
  map.set('orca-orcad', new OrcaAdapter({
    ctx,
    config,
    resolveCredential: async ref => await resolveCredentialRef(ctx, ref),
    activity: deps.activity,
    now: deps.now,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  }))
  return map
}

/**
 * Activate the Matter Bots host plugin.
 * @param ctx - plugin context with its required services available.
 * @param input - row configuration; omitted fields receive Config defaults.
 */
export function apply(ctx: Context, input: Partial<Config> = {}): void {
  // The Loader may already have resolved Config, handing `ui` as a Volatile reference; keep that
  // reference so browser-synced values stay live, and resolve only the remaining fields here.
  const raw: Record<string, unknown> = { ...(input as Record<string, unknown>) }
  const uiRef = raw.ui
  const keepUiRef = typeof uiRef === 'object' && uiRef !== null && typeof (uiRef as { get?: unknown }).get === 'function'
  if (keepUiRef) delete raw.ui
  const config = Config(raw as unknown as Config) as Config
  if (keepUiRef) config.ui = uiRef as Config['ui']
  if (!config.enabled) return
  const now = (): number => Date.now()
  const domain = openDshBotsDomain(ctx)
  const optionalServices = watchOptionalServices(ctx)
  const mutationQueue = new SerialQueue()
  const metrics = new BotsMetrics()
  const execution = new TimelineExecutionReader(ctx)
  const activity = new BotActivity(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    execution,
  })
  const usageRegistration = registerDshBotsUsageProjection(ctx)
  let workerRuns: WorkerRuns | undefined
  const usage = new DshBotsUsageCollector(ctx, {
    activity,
    registration: usageRegistration,
    now,
    resolveWorkerSession: async (sessionId) => await workerRuns?.resolveWorkerSession(sessionId),
  })
  let registry: BotRegistry | undefined
  let groups: BotGroups | undefined
  const wake = new BotWake(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    metrics,
    ensureHomeSession: async (botId) => {
      if (registry === undefined) return undefined
      return await registry.ensureHomeSession(botId)
    },
    onDelivered: async (openDomain, row, messageId, at) => {
      if (groups !== undefined) await groups.handleOutboxDelivered(openDomain, row, messageId, at)
    },
  })
  groups = new BotGroups(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    wake,
    metrics,
    resolveCredential: async ref => await resolveCredentialRef(ctx, ref),
  })
  const matter = new BotMatter(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    wake,
    metrics,
    onChannelEvent: async (frame) => {
      if (groups !== undefined) await groups.handleMatterChannelFrame(frame)
    },
  })
  const transition = new BotTransition(activity, execution, matter, {
    hasActiveForActivity: async activityId => await automations.hasActiveForActivity(activityId),
  })
  const scheduler = new BotScheduler(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    wake,
    metrics,
  })
  const worktree = new WorktreeManager(ctx, {
    ready: domain.ready,
    now,
    config,
    activity,
  })
  const adapters = createWorkerAdapters(ctx, config, {
    activity,
    now,
    botPermission: async (botId) => {
      const open = await domain.ready
      const bot = open.table('bots').get(botId)
      return typeof bot?.permissionMode === 'string' ? bot.permissionMode : undefined
    },
    readUsageState: async (sessionId) => {
      await usage.whenCaptured()
      return usage.peek(sessionId)?.state
    },
    resolveParentAgent: async (botId) => {
      const open = await domain.ready
      const bot = open.table('bots').get(botId)
      const homeSessionId = typeof bot?.homeSessionId === 'string' ? bot.homeSessionId : undefined
      if (homeSessionId === undefined) return undefined
      const agents = getHostService<{ get?(id: string): unknown }>(ctx, 'agents')
      const live = agents?.get?.(homeSessionId)
      if (live !== undefined) return live
      const controller = getHostService<{ resolveAgent?(id: string): Promise<unknown> | unknown }>(ctx, 'sessionController')
      if (controller?.resolveAgent === undefined) return undefined
      try {
        const resolved = await controller.resolveAgent(homeSessionId)
        if (typeof resolved === 'object' && resolved !== null && 'error' in resolved) return undefined
        if (typeof resolved === 'object' && resolved !== null && 'agent' in resolved) return (resolved as { agent?: unknown }).agent
        return resolved
      } catch {
        return undefined
      }
    },
  })
  workerRuns = new WorkerRuns({
    ctx,
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    wake,
    scheduler,
    metrics,
    worktree,
    adapters,
    usage,
  })
  registry = new BotRegistry(ctx, {
    ready: domain.ready,
    now,
    config,
    activity,
    mutationQueue,
    usage,
    onBotArchived: async ({ domain: openDomain, botId, now: at }) => {
      await wake.handleBotArchivedInDomain(openDomain, botId, at)
      await scheduler.handleBotArchivedInDomain(openDomain, botId, at)
      await workerRuns?.handleBotArchivedInDomain(openDomain, botId, at)
    },
  })
  const botViewOf = (bot: { readonly id: string; readonly homeSessionId?: string; readonly archivedAt?: number; readonly agentPreset?: string }) => ({
    id: bot.id,
    ...(bot.homeSessionId === undefined ? {} : { homeSessionId: bot.homeSessionId }),
    ...(bot.archivedAt === undefined ? {} : { archivedAt: bot.archivedAt }),
    ...(bot.agentPreset === undefined ? {} : { agentPreset: bot.agentPreset }),
  })
  const automations = new BotAutomations({
    ctx,
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    activity,
    wake,
    scheduler,
    metrics,
    resolveCredential: async ref => await resolveCredentialRef(ctx, ref),
    getBot: async (botId) => {
      try {
        return botViewOf(await registry!.getBot(botId))
      } catch (error) {
        if ((error as { readonly code?: unknown }).code === 'bots/not-found') return undefined
        throw error
      }
    },
    ensureHomeSession: async (botId) => {
      try {
        return botViewOf(await registry!.ensureHomeSession(botId))
      } catch {
        return undefined
      }
    },
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  })
  void new ActivityRegistrar(ctx, {
    activity,
    viewOfSession: session => execution.timelineViewOf(session),
    viewForSessionId: sessionId => execution.viewForSession(sessionId),
  })
  const tools = createActivityTools({ activity, transition, matter })
  installActivityTools(ctx, tools)
  const workerTools = createWorkerTools({ activity, workers: workerRuns })
  installWorkerTools(ctx, workerTools)
  const groupTools = createGroupTools({ activity, groups })
  installGroupTools(ctx, groupTools)
  wake.start()
  scheduler.start()
  matter.start()
  automations.start()
  installAutomationWebhookRoute(ctx, automations)
  void workerRuns.reconcile().catch((error: unknown) => {
    ctx.logger?.warn?.(`dsh-bots: worker reconcile failed: ${error instanceof Error ? error.message : 'unknown'}`)
  })
  ctx.provide(BOTS_WAKE_SERVICE, wake)
  ctx.provide(BOTS_MATTER_SERVICE, matter)
  ctx.provide(BOTS_SCHEDULER_SERVICE, scheduler)
  ctx.provide(BOTS_METRICS_SERVICE, metrics)
  ctx.provide(BOTS_ACTIVITY_SERVICE, activity)
  ctx.provide(BOTS_TRANSITION_SERVICE, transition)
  ctx.provide(BOTS_WORKERS_SERVICE, workerRuns)
  ctx.provide(BOTS_WORKTREE_SERVICE, worktree)
  ctx.provide(BOTS_AUTOMATIONS_SERVICE, automations)
  ctx.provide(BOTS_GROUPS_SERVICE, groups)
  const service = new BotAdminService(ctx, {
    ready: domain.ready,
    now,
    config,
    optionalServices,
    registry,
    activity,
    transition,
    execution,
    mutationQueue,
    usage,
    wake,
    automations,
    groups,
  })
  ctx.provide(MATTER_BOT_PROJECTION_SERVICE, createMatterBotProjection(registry))
  void service
}
