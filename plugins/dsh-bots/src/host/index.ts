/**
 * `@matter/dsh-bots` Host plugin entry.
 *
 * Owns the `dsh_bots` v5 session-layer domain, BotRegistry/Home, the thin
 * BotsStore, wake/scheduler/worker/channel-mapping/automation services, the
 * Matter issue write bridge and TaskProjection Timeline adapter, the host-only
 * `dsh-bots-usage` projection, the `dshBots` Remote facade, the single Bot
 * Home `dispatch_worker` tool, and optional service degradation. R3 removed
 * the self-built Activity domain, seven-column board, and `activity_*` tools;
 * R5 removed the self-built `bot_group_*` tools, group message/request
 * authority, and the legacy automation webhook route (Agent Channel and
 * `ctx.schedule` are the authorities). #186 removed the frozen legacy table
 * declarations from the domain; their directories remain on disk as archives.
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  BOTS_AUTOMATIONS_SERVICE,
  BOTS_GROUPS_SERVICE,
  BOTS_MATTER_SERVICE,
  BOTS_METRICS_SERVICE,
  BOTS_SCHEDULER_SERVICE,
  BOTS_PROJECTION_SERVICE,
  BOTS_STORE_SERVICE,
  BOTS_TOOLKIT_SERVICE,
  BOTS_WAKE_SERVICE,
  BOTS_WORKERS_SERVICE,
  BOTS_WORKTREE_SERVICE,
} from '../shared/constants.ts'
import { BotsStore } from './store.ts'
import { TaskProjection } from './task-projection.ts'
import { Config, validateExecHostConfig } from './config.ts'
import type { Config as BotsConfig } from './config.ts'
import { BotAutomations } from './automations.ts'
import { resolveCredentialRef } from './credentials.ts'
import { openDshBotsDomain } from './domain.ts'
import { createBotToolkit, installBotToolGuard, type BotToolkit } from './toolkit.ts'
import { BotGroups } from './groups.ts'
import { MatterChannelAdapter } from './matter-channel-adapter.ts'
import { OrcaAdapter } from './orca-adapter.ts'
import { getHostService } from './home-session.ts'
import { BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { BotAdminService } from './remote.ts'
import { createMatterBotProjection, MATTER_BOT_PROJECTION_SERVICE, BotRegistry } from './registry.ts'
import { BotScheduler } from './scheduler.ts'
import { REQUIRED_SERVICES, watchOptionalServices } from './services.ts'
import { BotMatter } from './matter.ts'
import { DshBotsUsageCollector, registerDshBotsUsageProjection } from './usage.ts'
import { registerDshBotsWorkerProjection } from './worker-projection.ts'
import { BotWake } from './wake.ts'
import { WorkerRuns } from './worker.ts'
import { DshAdapter } from './worker-dsh.ts'
import { ExternalCliAdapter } from './worker-cli.ts'
import { createWorkerTools, WORKER_TOOL_NAMES } from './worker-tools.ts'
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
export { BotMatter } from './matter.ts'
export type {
  BotMatterDeps,
  MatterIntentKind,
  MatterIntentRecord,
  MatterIntentState,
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
export { SerialQueue } from './queue.ts'
export { BotWake, buildWakeDigest, normalizeIdempotencyKey, normalizeWakeDigestItem, outboxDto } from './wake.ts'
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
export { BotAutomations } from './automations.ts'
export type {
  AutomationBotView,
  AutomationCleanupResult,
  AutomationInboundEvent,
  AutomationIngressResult,
  AutomationRecord,
  AutomationTriggerRecord,
  BotAutomationsDeps,
  ScheduleServiceLike,
  WebhookRuntimeLike,
} from './automations.ts'
export { resolveCredentialRef } from './credentials.ts'
export { WorktreeManager, WorktreeError, exportLegacyWorktreeRows, parseWorktreePorcelain } from './worktree.ts'
export type {
  CreateWorktreeRequest,
  RemoveWorktreeRequest,
  WorktreeInfo,
  WorktreeManagerDeps,
  WorktreePreflight,
} from './worktree.ts'
export {
  ExecHostFailure,
  ExecHostOperations,
  RemoteBotHome,
  applyRemoteSessionPlacement,
  createRemoteWorkspacePlaceholder,
  execHostFailureToRemoteError,
  execHostFailureToWorkerInfo,
  getExecHostOption,
  getExecHostPolicy,
  getExecHostRegistry,
  mapExecHostFailure,
  remoteHomeFor,
  requireRemoteSessionServices,
  resolveBotHost,
  resolveHost,
} from './exec-host.ts'
export { validateExecHostConfig } from './config.ts'
export type {
  AllowedHostLike,
  ExecHostFailureKind,
  ExecHostOptionLike,
  ExecHostPolicyLike,
  LocalResolvedHost,
  RemoteHomeProjection,
  ResolvedHost,
  SshResolvedHost,
} from './exec-host.ts'
export {
  LOCAL_HOST_ID,
  SSH_ALIAS_PATTERN,
  SSH_EXEC_HOST_HANDLE_PREFIX,
  botHostKey,
  execHostHandleForAlias,
  isValidSshAlias,
  normalizeHostId,
  parseHostId,
  sshHostId,
  worktreeHostKey,
  worktreeIdentityKey,
} from '../shared/host-identity.ts'
export type { ParsedHostId, ParseHostIdResult } from '../shared/host-identity.ts'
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
export { WORKER_TOOL_NAMES, createWorkerTools } from './worker-tools.ts'
export type { WorkerToolDeps } from './worker-tools.ts'
export { BotsMetrics } from './metrics.ts'
export type { BotsLogger } from './metrics.ts'
export {
  BotGroups,
  GROUP_REQUEST_MAX_DEPTH,
} from './groups.ts'
export type {
  BotGroupsDeps,
  CreateGroupRoomInput,
  GroupRoomRecord,
  UpdateGroupRoomInput,
} from './groups.ts'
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
export { createBotToolkit, installBotToolGuard } from './toolkit.ts'
export type {
  BotGuardDenial,
  BotGuardExecution,
  BotOwnershipIndex,
  BotToolkit,
  BotToolkitDeps,
} from './toolkit.ts'
export {
  BOTS_WORKER_PROJECTION_KEY,
  BOTS_WORKER_STATE_VERSION,
  applyDshBotsWorker,
  createDshBotsWorkerProjection,
  dshBotsWorkerStateSchema,
  emptyDshBotsWorkerState,
  registerDshBotsWorkerProjection,
} from './worker-projection.ts'
export type { DshBotsWorkerState, WorkerProjectionHandle } from './worker-projection.ts'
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
  BOTS_STORE_SERVICE,
  BOTS_TOOLKIT_SERVICE,
  BOTS_WAKE_SERVICE,
  BOTS_WORKERS_SERVICE,
  BOTS_WORKTREE_SERVICE,
  BOTS_WORKER_PRESET_ID,
  AUTOMATION_WEBHOOK_KIND,
  AUTOMATION_CHANNEL_CURSOR_PREFIX,
} from '../shared/constants.ts'

interface WorkerAdapterHostDeps {
  readonly workerProjection: Promise<import('./worker-projection.ts').WorkerProjectionHandle | undefined>
  readonly botPermission: (botId: string) => Promise<string | undefined>
  readonly readUsageState: (sessionId: string) => Promise<{ readonly turns: number; readonly lastAssistantText?: string } | undefined>
  readonly resolveParentAgent: (botId: string) => Promise<unknown>
  readonly now: () => number
  readonly projection?: Pick<TaskProjection, 'observeTodoWrite' | 'observeWorkerTerminal'>
}

function createWorkerAdapters(ctx: Context, config: BotsConfig, deps: WorkerAdapterHostDeps): Map<WorkerAdapterKind, WorkerAdapter> {
  const map = new Map<WorkerAdapterKind, WorkerAdapter>()
  map.set('dsh-session', new DshAdapter({
    ctx,
    config,
    workerProjection: deps.workerProjection,
    botPermission: deps.botPermission,
    readUsageState: deps.readUsageState,
    ...(deps.projection === undefined ? {} : { projection: deps.projection }),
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
    now: deps.now,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  }))
  map.set('orca-orcad', new OrcaAdapter({
    ctx,
    config,
    resolveCredential: async ref => await resolveCredentialRef(ctx, ref),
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
  const execHostProblems = validateExecHostConfig(config.execHost)
  if (execHostProblems.length > 0) {
    throw new Error(`dsh-bots: invalid execHost config: ${execHostProblems.join('; ')}`)
  }
  if (!config.execHost.enabled && (config.execHost.aliases?.length ?? 0) > 0) {
    ctx.logger?.warn?.('dsh-bots: execHost.enabled=false; configured execHost.aliases are ignored until execution hosts are enabled')
  }
  const now = (): number => Date.now()
  const domain = openDshBotsDomain(ctx)
  const optionalServices = watchOptionalServices(ctx)
  const mutationQueue = new SerialQueue()
  const metrics = new BotsMetrics()
  const store = new BotsStore(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
  })
  const usageRegistration = registerDshBotsUsageProjection(ctx)
  const workerProjectionRegistration = registerDshBotsWorkerProjection(ctx)
  let workerRuns: WorkerRuns | undefined
  const usage = new DshBotsUsageCollector(ctx, {
    store,
    registration: usageRegistration,
    now,
    resolveWorkerSession: async (sessionId) => await workerRuns?.resolveWorkerSession(sessionId),
  })
  let registry: BotRegistry | undefined
  const groups = new BotGroups(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    store,
    metrics,
  })
  const wake = new BotWake(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    store,
    metrics,
    ensureHomeSession: async (botId) => {
      if (registry === undefined) return undefined
      return await registry.ensureHomeSession(botId)
    },
  })
  let automations!: BotAutomations
  const matter = new BotMatter(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    store,
    wake,
    metrics,
    hasActiveAutomation: async issueId => automations.hasActiveForIssue(issueId),
    onChannelEvent: async (frame) => {
      // R5: Matter `channel/*` frames feed the thin automation webhook event source only.
      await automations.handleChannelFrame(frame)
    },
  })
  const scheduler = new BotScheduler(ctx, {
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    store,
    wake,
    metrics,
  })
  const worktree = new WorktreeManager(ctx, {
    ready: domain.ready,
    now,
    config,
  })
  const projection = new TaskProjection(ctx, {
    ready: domain.ready,
    now,
    config,
    store,
    getClient: async () => await matter.getClient(),
    isConfigured: () => matter.isConfigured(),
    metrics,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  })
  const adapters = createWorkerAdapters(ctx, config, {
    projection,
    workerProjection: workerProjectionRegistration,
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
    store,
    wake,
    scheduler,
    projection,
    metrics,
    worktree,
    adapters,
    usage,
    usageProjection: usage,
  })
  const workerTools = createWorkerTools({ store, workers: workerRuns })
  const workerByName = new Map(workerTools.map(definition => [definition.name, definition]))
  // Every retained tool is a Bot Home action; the preset row installs them on
  // each qualifying Home agent's `agent.ctx`. R5 leaves `dispatch_worker` as the
  // single Bot Home tool (the self-built `bot_group_*` tools are deleted;
  // Agent Channel MCP/Remote carries group communication).
  const toolkit: BotToolkit = createBotToolkit({
    ctx,
    ready: domain.ready,
    presetTools: [],
    homeTools: [
      ...WORKER_TOOL_NAMES.flatMap(name => {
        const definition = workerByName.get(name)
        return definition === undefined ? [] : [definition]
      }),
    ],
  })
  installBotToolGuard(ctx, toolkit)
  ctx.provide(BOTS_TOOLKIT_SERVICE, toolkit)

  registry = new BotRegistry(ctx, {
    ready: domain.ready,
    now,
    config,
    store,
    mutationQueue,
    usage,
    toolkit: {
      notePendingHome: (sessionId, botId) => toolkit.notePendingHome(sessionId, botId),
      forgetPendingHome: (sessionId) => toolkit.forgetPendingHome(sessionId),
    },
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
  automations = new BotAutomations({
    ctx,
    ready: domain.ready,
    now,
    config,
    queue: mutationQueue,
    store,
    wake,
    scheduler,
    metrics,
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
  wake.start()
  scheduler.start()
  matter.start()
  automations.start()
  void workerRuns.reconcile().catch((error: unknown) => {
    ctx.logger?.warn?.(`dsh-bots: worker reconcile failed: ${error instanceof Error ? error.message : 'unknown'}`)
  })
  // Attach existing Home sessions without a Workspace to the shared `Bots`
  // Workspace once the optional registry is mounted; a missing service degrades.
  const startedRegistry = registry
  const reconcileHomeWorkspaces = (scope: { readonly logger?: { info?(message: string): void; warn?(message: string): void } }): void => {
    void startedRegistry.reconcileHomeWorkspaces().then((summary) => {
      if (summary.attached === 0 && summary.failed === 0) return
      scope.logger?.info?.(`dsh-bots: Home sessions attached to Bots workspace: ${summary.attached}, failed: ${summary.failed}`)
    }).catch((error: unknown) => {
      scope.logger?.warn?.(`dsh-bots: Home session workspace reconcile failed: ${error instanceof Error ? error.message : 'unknown'}`)
    })
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['workspaceRegistry'], (scope) => {
      reconcileHomeWorkspaces(scope as unknown as { readonly logger?: { info?(message: string): void; warn?(message: string): void } })
    })
  } else {
    reconcileHomeWorkspaces(ctx)
  }
  ctx.provide(BOTS_WAKE_SERVICE, wake)
  ctx.provide(BOTS_MATTER_SERVICE, matter)
  ctx.provide(BOTS_SCHEDULER_SERVICE, scheduler)
  ctx.provide(BOTS_METRICS_SERVICE, metrics)
  ctx.provide(BOTS_STORE_SERVICE, store)
  ctx.provide(BOTS_PROJECTION_SERVICE, projection)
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
    store,
    matter,
    mutationQueue,
    usage,
    wake,
    automations,
    groups,
  })
  ctx.provide(MATTER_BOT_PROJECTION_SERVICE, createMatterBotProjection(registry))
  void service
}
