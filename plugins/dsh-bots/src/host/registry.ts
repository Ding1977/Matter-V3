/**
 * BotRegistry: durable Bot records, home directories, Home session binding,
 * idempotent writes, audit events, and the read-only projection consumed by
 * the `dshBots` Remote facade and ui-matter's member page.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import {
  BOTS_CHANGED_EVENT,
  MATTER_BOT_PROJECTION_SERVICE,
} from '../shared/constants.ts'
import type {
  ArchiveBotRequestDto,
  BotCountsDto,
  BotDetailDto,
  BotLaunchDto,
  BotSummaryDto,
  BotsChangedEvent,
  BotsSnapshotDto,
  CreateBotRequestDto,
  RestoreBotRequestDto,
  UpdateBotPatchDto,
  UpdateBotRequestDto,
} from '../shared/remote-types.ts'
import type { BotActivity } from './activity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { SerialQueue } from './queue.ts'
import {
  BotValidationError,
  allocateFolder,
  assertInsideRoot,
  deriveFolderSlug,
  ensureBotsRoot,
  normalizeLaunch,
  prepareBotHome,
  readHomeProjection,
  truncateText,
  validateAgentPreset,
  validateAvatar,
  validateAvatarColor,
  validateBoolean,
  validateBotFolder,
  validateBotId,
  validateBotName,
  validatePermissionMode,
  validateRequestId,
  validateSidebarOrder,
  validateWhoCanAsk,
} from './home-dir.ts'
import {
  applyBotLaunchAndPermission,
  createHomeSession,
  findLiveAgent,
  getHostService,
  HomeServiceUnavailableError as HomeServiceUnavailableErrorValue,
  inspectHomeSession,
  installBotPromptSection,
  isAgentLike,
  resolveAgentViaController,
  type AgentLike,
  type BotPromptInstallation,
  type SessionControllerLike,
} from './home-session.ts'

/** One indexed Matter identity allowed to ask a Bot questions. */
export interface WhoCanAskEntry {
  readonly kind: 'member' | 'channel-member' | 'group'
  readonly id: string
  readonly name?: string
  readonly source?: 'matter' | 'manual'
}

/** Durable Bot record stored in the `bots` table. */
export interface BotRecord {
  readonly id: string
  readonly hostId: string
  readonly name: string
  readonly folder: string
  readonly homeDir: string
  readonly avatar?: string | null
  readonly avatarColor?: string
  readonly agentPreset: string
  readonly launch?: BotLaunchDto
  readonly permissionMode?: string
  readonly homeSessionId?: string
  readonly homeSessionState?: 'ready' | 'pending' | 'missing'
  readonly whoCanAsk: readonly WhoCanAskEntry[]
  readonly sidebarOrder?: number
  readonly paused: boolean
  readonly archivedAt?: number
  readonly matters?: {
    readonly memberId?: string
    readonly channelIds?: readonly string[]
  }
  readonly importedFrom?: {
    readonly kind: 'orca'
    readonly path: string
    readonly at: number
  }
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

/** Host-provided read-only Bot projection shape consumed by ui-matter. */
export interface MatterBotProjection {
  listBots(): Promise<readonly BotSummaryDto[]>
  getBot(botId: string): Promise<BotDetailDto>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Read-only Bot projection service for the Matter member page. */
    matterBotProjection: MatterBotProjection
  }

  interface Events {
    /** One client-visible Bots read-model change; never carries message bodies. */
    'dshBots/changed'(payload: BotsChangedEvent): void
  }
}

/** Dependencies of one BotRegistry instance. */
export interface BotRegistryDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  /** Shared Activity service supplying real Bot counts. */
  readonly activity?: BotActivity
  /** Shared mutation queue so Bot and Activity revision writes serialize together. */
  readonly mutationQueue?: SerialQueue
  /** Optional usage preview lookup for lastMessagePreview/lastMessageAt. */
  readonly usage?: { previewOf(sessionId: string): { readonly text: string; readonly at: number } | undefined }
  /** Archive hook that cancels pending outbox rows and queued scheduler jobs in the same write chain. */
  readonly onBotArchived?: (input: {
    readonly domain: DshBotsDomain
    readonly botId: string
    readonly now: number
  }) => Promise<void> | void
}

interface BotEventInput {
  readonly botId: string
  readonly kind: string
  readonly at: number
  readonly actor?: string
  readonly summary?: string
  readonly requestId?: string
  readonly rev?: number
}

interface PendingIdempotency {
  readonly fingerprint: string
  readonly promise: Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(String(value))
}

function emptyCounts(): BotCountsDto {
  return { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 }
}

function isBotValidationError(error: unknown): error is BotValidationError {
  return error instanceof BotValidationError
}

/** Durable Bot lifecycle service and in-process projection provider. */
export class BotRegistry {
  private readonly mutationQueue: SerialQueue
  private readonly idempotencyInflight = new Map<string, PendingIdempotency>()
  private readonly homeSessionTasks = new Map<string, Promise<BotDetailDto>>()
  private readonly sessionToBot = new Map<string, string>()
  private readonly pendingSessionToBot = new Map<string, string>()
  private readonly configuredSessions = new Set<string>()
  private readonly agentInjections = new Map<string, BotPromptInstallation>()
  private readonly ownedAgentHandles = new Map<string, { dispose(): Promise<void> | void }>()
  private rootPromise: Promise<string> | undefined
  private indexedDomain: DshBotsDomain | undefined
  private readonly presetNames = new Map<string, string>()

  /**
   * @param ctx - owning Cordis context for events, optional services, and cleanup.
   * @param deps - domain readiness, clock, and resolved plugin config.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotRegistryDeps) {
    this.mutationQueue = deps.mutationQueue ?? new SerialQueue()
    this.installAgentHooks()
    this.installCleanup()
  }

  /** Read the visible Bots snapshot with the domain's current revision. */
  async getSnapshot(): Promise<BotsSnapshotDto> {
    const domain = await this.openDomain()
    this.indexDomain(domain)
    const bots = await this.buildSummaries(domain, false)
    return {
      revision: domain.global.get().revision,
      generatedAt: this.deps.now(),
      bots,
    }
  }

  /** List visible non-archived Bots as summaries. */
  async listBots(): Promise<readonly BotSummaryDto[]> {
    const domain = await this.openDomain()
    this.indexDomain(domain)
    return this.buildSummaries(domain, false)
  }

  /** Read one Bot detail or reject with `bots/not-found`. */
  async getBot(botId: string): Promise<BotDetailDto> {
    const id = this.validated(() => validateBotId(botId))
    const domain = await this.openDomain()
    this.indexDomain(domain)
    const bot = this.requireBot(domain, id)
    return this.buildDetail(domain, bot)
  }

  /** Create one Bot, its home directory, and attempt its Home session. */
  async createBot(request: unknown): Promise<BotSummaryDto> {
    if (!isRecord(request)) this.invalid('request', 'must-be-object')
    const requestId = this.validated(() => validateRequestId(request.requestId))
    try {
      return await this.runIdempotent('createBot', requestId, request, async () => {
        const input = this.validateCreateRequest(request)
        const prepared = await this.serialize(async () => {
          const domain = await this.openDomain()
          this.indexDomain(domain)
          const root = await this.getRoot()
          const existingFolders = new Set<string>()
          for (const [key, row] of domain.table('bots').entries()) {
            void key
            existingFolders.add(row.folder)
          }
          let folder: string
          let homeDir: string
          if (input.folder !== undefined) {
            folder = input.folder
            if (existingFolders.has(folder)) this.invalid('folder', 'already-in-use')
            try {
              homeDir = await assertInsideRoot(root, path.join(root, folder))
            } catch (error) {
              if (isBotValidationError(error)) this.invalid(error.field, error.reason)
              throw error
            }
          } else {
            folder = await allocateFolder(root, deriveFolderSlug(input.name), existingFolders)
            try {
              homeDir = await assertInsideRoot(root, path.join(root, folder))
            } catch (error) {
              if (isBotValidationError(error)) this.invalid(error.field, error.reason)
              throw error
            }
          }
          const now = this.deps.now()
          const record: BotRecord = {
            id: `bot_${randomUUID()}`,
            hostId: 'local',
            name: input.name,
            folder,
            homeDir,
            ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
            ...(input.avatarColor === undefined ? {} : { avatarColor: input.avatarColor }),
            agentPreset: input.agentPreset ?? this.deps.config.agentPreset,
            ...(input.launch === undefined ? {} : { launch: input.launch }),
            ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
            homeSessionState: 'pending',
            whoCanAsk: [],
            paused: false,
            createdAt: now,
            updatedAt: now,
            rev: 1,
          }
          await domain.table('bots').put(record.id, record as never)
          await this.appendEvent(domain, {
            botId: record.id,
            kind: 'bot/created',
            at: now,
            actor: 'owner',
            summary: `created bot "${record.name}" in folder ${record.folder}`,
            requestId,
            rev: record.rev,
          })
          await this.bumpRevision(domain, record.id)
          return record
        })

        try {
          await this.ensureShared(prepared.id, requestId)
        } catch (error) {
          const code = (error as { readonly code?: unknown }).code
          this.ctx.logger?.warn?.(`dsh-bots: bot ${prepared.id} created without a ready Home session (${typeof code === 'string' ? code : 'home-session-failed'})`)
        }
        const domain = await this.openDomain()
        this.indexDomain(domain)
        const latest = this.requireBot(domain, prepared.id)
        return this.buildSummary(domain, latest)
      })
    } catch (error) {
      this.rethrowValidation(error)
      throw error
    }
  }

  /** Update editable Bot fields with optimistic locking and request idempotency. */
  async updateBot(request: unknown): Promise<BotDetailDto> {
    if (!isRecord(request)) this.invalid('request', 'must-be-object')
    const requestId = this.validated(() => validateRequestId(request.requestId))
    try {
      return await this.runIdempotent('updateBot', requestId, request, async () => {
        const botId = this.validated(() => validateBotId(request.botId))
        const patchInput = request.patch
        if (!isRecord(patchInput)) this.invalid('patch', 'must-be-object')
        const patch = this.validateUpdatePatch(patchInput)
        const expectedRev = request.expectedRev
        if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
          this.invalid('expectedRev', 'invalid')
        }
        return await this.serialize(async () => {
          const domain = await this.openDomain()
          this.indexDomain(domain)
          const current = this.requireBot(domain, botId)
          if (expectedRev !== undefined && expectedRev !== current.rev) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Bot revision conflict', { rev: current.rev, entity: 'bot' })
          }
          const now = this.deps.now()
          const next = this.applyBotPatch(current, patch, now)
          await domain.table('bots').put(botId, next as never)
          const changedKeys = Object.keys(patch)
          const nonPauseChanged = changedKeys.some(key => key !== 'paused')
          const pauseChanged = 'paused' in patch && patch.paused !== current.paused
          if (nonPauseChanged || !pauseChanged) {
            await this.appendEvent(domain, {
              botId,
              kind: 'bot/updated',
              at: now,
              actor: 'owner',
              summary: `updated ${changedKeys.length === 0 ? 'no fields' : changedKeys.sort().join(', ')}`,
              requestId,
              rev: next.rev,
            })
          }
          if (pauseChanged) {
            await this.appendEvent(domain, {
              botId,
              kind: patch.paused === true ? 'bot/paused' : 'bot/resumed',
              at: now,
              actor: 'owner',
              summary: patch.paused === true ? 'paused Bot' : 'resumed Bot',
              requestId,
              rev: next.rev,
            })
          }
          await this.bumpRevision(domain, botId)
          return this.buildDetail(domain, next)
        })
      })
    } catch (error) {
      this.rethrowValidation(error)
      throw error
    }
  }

  /** Ensure the Bot has a live, unarchived Home session; concurrent calls share one task. */
  async ensureHomeSession(botId: string): Promise<BotDetailDto> {
    const id = this.validated(() => validateBotId(botId))
    return await this.ensureShared(id)
  }

  /** Share one in-flight Home-session task per Bot across create and ensure callers. */
  private async ensureShared(botId: string, requestId?: string): Promise<BotDetailDto> {
    const existing = this.homeSessionTasks.get(botId)
    if (existing !== undefined) return await existing
    const task = this.ensureHomeSessionInternal(botId, requestId)
    this.homeSessionTasks.set(botId, task)
    try {
      return await task
    } finally {
      if (this.homeSessionTasks.get(botId) === task) this.homeSessionTasks.delete(botId)
    }
  }

  /** Archive a Bot and hide it from snapshot lists while preserving files and history. */
  async archiveBot(request: unknown): Promise<BotDetailDto> {
    if (!isRecord(request)) this.invalid('request', 'must-be-object')
    const requestId = this.validated(() => validateRequestId(request.requestId))
    try {
      return await this.runIdempotent('archiveBot', requestId, request, async () => {
        const botId = this.validated(() => validateBotId(request.botId))
        const expectedRev = request.expectedRev
        if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
          this.invalid('expectedRev', 'invalid')
        }
        return await this.serialize(async () => {
          const domain = await this.openDomain()
          this.indexDomain(domain)
          const current = this.requireBot(domain, botId)
          if (expectedRev !== undefined && expectedRev !== current.rev) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Bot revision conflict', { rev: current.rev, entity: 'bot' })
          }
          if (current.archivedAt !== undefined) return this.buildDetail(domain, current)
          const now = this.deps.now()
          const next: BotRecord = { ...current, archivedAt: now, updatedAt: now, rev: current.rev + 1 }
          await domain.table('bots').put(botId, next as never)
          await this.appendEvent(domain, {
            botId,
            kind: 'bot/archived',
            at: now,
            actor: 'owner',
            summary: 'archived Bot',
            requestId,
            rev: next.rev,
          })
          if (this.deps.onBotArchived !== undefined) {
            await this.deps.onBotArchived({ domain, botId, now })
          }
          await this.bumpRevision(domain, botId)
          return this.buildDetail(domain, next)
        })
      })
    } catch (error) {
      this.rethrowValidation(error)
      throw error
    }
  }

  /** Restore an archived Bot to the default visible list. */
  async restoreBot(request: unknown): Promise<BotDetailDto> {
    if (!isRecord(request)) this.invalid('request', 'must-be-object')
    const requestId = this.validated(() => validateRequestId(request.requestId))
    try {
      return await this.runIdempotent('restoreBot', requestId, request, async () => {
        const botId = this.validated(() => validateBotId(request.botId))
        const expectedRev = request.expectedRev
        if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
          this.invalid('expectedRev', 'invalid')
        }
        return await this.serialize(async () => {
          const domain = await this.openDomain()
          this.indexDomain(domain)
          const current = this.requireBot(domain, botId)
          if (expectedRev !== undefined && expectedRev !== current.rev) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Bot revision conflict', { rev: current.rev, entity: 'bot' })
          }
          if (current.archivedAt === undefined) return this.buildDetail(domain, current)
          const now = this.deps.now()
          const { archivedAt: _archivedAt, ...rest } = current
          const next: BotRecord = { ...rest, updatedAt: now, rev: current.rev + 1 }
          await domain.table('bots').put(botId, next as never)
          await this.appendEvent(domain, {
            botId,
            kind: 'bot/restored',
            at: now,
            actor: 'owner',
            summary: 'restored Bot from archive',
            requestId,
            rev: next.rev,
          })
          await this.bumpRevision(domain, botId)
          return this.buildDetail(domain, next)
        })
      })
    } catch (error) {
      this.rethrowValidation(error)
      throw error
    }
  }

  /** Detach and clean up per-agent prompt effects and owned fallback agents. */
  disposeHostResources(): void {
    for (const injection of this.agentInjections.values()) injection.dispose()
    this.agentInjections.clear()
    this.configuredSessions.clear()
    for (const handle of this.ownedAgentHandles.values()) {
      try {
        const disposed = handle.dispose()
        if (disposed !== undefined && typeof (disposed as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(disposed).catch((error: unknown) => {
            this.ctx.logger?.warn?.(`dsh-bots: owned Home agent dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
          })
        }
      } catch (error) {
        this.ctx.logger?.warn?.(`dsh-bots: owned Home agent dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
      }
    }
    this.ownedAgentHandles.clear()
    this.pendingSessionToBot.clear()
  }

  private async ensureHomeSessionInternal(botId: string, requestId?: string): Promise<BotDetailDto> {
    const domain = await this.openDomain()
    this.indexDomain(domain)
    const bot = this.requireBot(domain, botId)
    const previousId = bot.homeSessionId
    const controller = this.sessionController()
    try {
      const root = await this.getRoot()
      try {
        await prepareBotHome(root, bot.folder)
      } catch (error) {
        if (isBotValidationError(error)) this.invalid(error.field, error.reason)
        this.invalid('homeDir', 'prepare-failed')
      }
      let agent: AgentLike | undefined
      let needsCreate = previousId === undefined
      let repairKind: 'created' | 'repaired' = previousId === undefined ? 'created' : 'repaired'
      if (previousId !== undefined) {
        const inspection = await inspectHomeSession(this.ctx, controller, previousId)
        if (inspection.kind === 'present') {
          needsCreate = false
          agent = inspection.agent
        } else if (inspection.kind === 'unknown' && bot.homeSessionState === 'ready') {
          needsCreate = false
        } else {
          needsCreate = true
          repairKind = 'repaired'
        }
      }
      if (!needsCreate) {
        if (agent !== undefined && !this.configuredSessions.has(agent.id)) {
          await this.configureAgent(domain, bot, agent, controller)
        }
        if (bot.homeSessionState === 'ready' && previousId !== undefined) {
          return await this.buildDetail(domain, bot)
        }
        const ready = await this.markHomeReady(domain, botId, previousId as string, existingSessionKind(repairKind, previousId), requestId, agent)
        return ready
      }
      const desiredSessionId = `session-${randomUUID()}`
      this.pendingSessionToBot.set(desiredSessionId, botId)
      let created
      try {
        created = await createHomeSession(this.ctx, controller, bot, desiredSessionId)
      } catch (error) {
        this.pendingSessionToBot.delete(desiredSessionId)
        throw error
      }
      this.pendingSessionToBot.delete(desiredSessionId)
      this.sessionToBot.set(created.sessionId, botId)
      if (created.ownedHandle !== undefined) {
        this.ownedAgentHandles.set(created.sessionId, created.ownedHandle)
      }
      agent = created.agent ?? findLiveAgent(this.ctx, created.sessionId, controller)
      if (agent === undefined && controller !== undefined) {
        try {
          agent = await resolveAgentViaController(controller, created.sessionId)
        } catch {
          agent = undefined
        }
      }
      if (agent === undefined) {
        throw new HomeServiceUnavailableErrorValue('sessionController', 'created-agent-not-found')
      }
      if (!this.configuredSessions.has(agent.id)) {
        await this.configureAgent(domain, bot, agent, controller)
      }
      const eventKind = previousId === undefined ? 'home-session/created' : 'home-session/repaired'
      return await this.markHomeReady(domain, botId, created.sessionId, eventKind, requestId, agent)
    } catch (error) {
      await this.markHomeMissing(botId, undefined).catch(() => undefined)
      if (error instanceof HomeServiceUnavailableErrorValue) {
        throw new RemoteError(BOT_ERROR_CODES.notReady, error.message, {
          service: error.service,
          reason: error.reason,
        })
      }
      if (isBotValidationError(error)) this.invalid(error.field, error.reason)
      if ((error as { readonly code?: unknown }).code === BOT_ERROR_CODES.invalid) throw error
      const code = typeof (error as { readonly code?: unknown }).code === 'string'
        ? (error as { readonly code: string }).code
        : 'home-session-create-failed'
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready', {
        service: 'sessionController',
        reason: code,
      })
    }
  }

  private async markHomeReady(
    domain: DshBotsDomain,
    botId: string,
    sessionId: string,
    eventKind: 'home-session/created' | 'home-session/repaired',
    requestId: string | undefined,
    agent: AgentLike | undefined,
  ): Promise<BotDetailDto> {
    this.sessionToBot.set(sessionId, botId)
    void agent
    return await this.serialize(async () => {
      const opened = await this.openDomain()
      void domain
      const current = this.requireBot(opened, botId)
      const now = this.deps.now()
      const next: BotRecord = {
        ...current,
        homeSessionId: sessionId,
        homeSessionState: 'ready',
        updatedAt: now,
        rev: current.rev + 1,
      }
      await opened.table('bots').put(botId, next as never)
      await this.appendEvent(opened, {
        botId,
        kind: eventKind,
        at: now,
        actor: 'system',
        summary: `${eventKind === 'home-session/created' ? 'created' : 'repaired'} Home session ${sessionId}`,
        ...(requestId === undefined ? {} : { requestId }),
        rev: next.rev,
      })
      await this.bumpRevision(opened, botId)
      return this.buildDetail(opened, next)
    })
  }

  private async markHomeMissing(botId: string, keepSessionId: string | undefined): Promise<void> {
    await this.serialize(async () => {
      const domain = await this.openDomain()
      const current = domain.table('bots').get(botId)
      if (current === undefined) return
      if (current.homeSessionState === 'missing' && current.homeSessionId === keepSessionId) return
      const now = this.deps.now()
      const next: BotRecord = {
        ...(current as BotRecord),
        ...(keepSessionId === undefined ? { homeSessionId: undefined } : { homeSessionId: keepSessionId }),
        homeSessionState: 'missing',
        updatedAt: now,
        rev: current.rev + 1,
      }
      await domain.table('bots').put(botId, next as never)
      await this.bumpRevision(domain, botId)
    })
  }

  private async configureAgent(
    domain: DshBotsDomain,
    bot: BotRecord,
    agent: AgentLike,
    controller: SessionControllerLike | undefined,
  ): Promise<void> {
    void domain
    if (this.configuredSessions.has(agent.id)) return
    this.configuredSessions.add(agent.id)
    try {
      await applyBotLaunchAndPermission(this.ctx, this.deps.config, bot, agent, controller)
      const root = await this.getRoot()
      const injection = installBotPromptSection(this.ctx, agent, root, bot.homeDir, bot.id)
      if (injection !== undefined) this.agentInjections.set(agent.id, injection)
    } catch (error) {
      this.configuredSessions.delete(agent.id)
      throw error
    }
  }

  private installAgentHooks(): void {
    const on = (this.ctx as unknown as {
      readonly on?: (name: string, listener: (...args: unknown[]) => unknown, options?: unknown) => unknown
    }).on
    if (typeof on !== 'function') return
    try {
      on.call(this.ctx, 'agent/created', (payload: unknown) => this.handleAgentCreated(payload))
      on.call(this.ctx, 'agent/disposed', (payload: unknown) => this.handleAgentDisposed(payload))
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: failed to subscribe agent lifecycle events: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  private installCleanup(): void {
    const effect = (this.ctx as unknown as {
      readonly effect?: (callback: () => () => unknown, label?: string) => unknown
    }).effect
    if (typeof effect !== 'function') return
    try {
      effect.call(this.ctx, () => () => this.disposeHostResources(), 'dsh-bots: BotRegistry cleanup')
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: failed to install BotRegistry cleanup: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  private async handleAgentCreated(payload: unknown): Promise<void> {
    const agent = isAgentLike(payload)
      ? payload
      : isAgentLike((payload as { readonly agent?: unknown } | undefined)?.agent)
        ? (payload as { readonly agent: AgentLike }).agent
        : undefined
    if (agent === undefined) return
    let botId = this.pendingSessionToBot.get(agent.id) ?? this.sessionToBot.get(agent.id)
    let domain = this.indexedDomain
    if (domain === undefined) {
      try {
        domain = await this.openDomain()
        this.indexDomain(domain)
      } catch {
        return
      }
    }
    if (botId === undefined) {
      for (const [, row] of domain.table('bots').entries()) {
        if (row.homeSessionId === agent.id) {
          botId = row.id
          break
        }
      }
    }
    if (botId === undefined) return
    const bot = domain.table('bots').get(botId) as BotRecord | undefined
    if (bot === undefined) return
    this.pendingSessionToBot.delete(agent.id)
    this.sessionToBot.set(agent.id, botId)
    if (this.configuredSessions.has(agent.id)) return
    await this.configureAgent(domain, bot, agent, this.sessionController())
  }

  private handleAgentDisposed(payload: unknown): void {
    const agent = isAgentLike(payload)
      ? payload
      : isAgentLike((payload as { readonly agent?: unknown } | undefined)?.agent)
        ? (payload as { readonly agent: AgentLike }).agent
        : undefined
    if (agent === undefined) return
    const injection = this.agentInjections.get(agent.id)
    if (injection !== undefined) {
      injection.dispose()
      this.agentInjections.delete(agent.id)
    }
    this.configuredSessions.delete(agent.id)
  }

  private sessionController(): SessionControllerLike | undefined {
    return getHostService<SessionControllerLike>(this.ctx, 'sessionController')
  }

  private validateCreateRequest(request: Record<string, unknown>): {
    readonly name: string
    readonly folder?: string
    readonly avatar?: string
    readonly avatarColor?: string
    readonly agentPreset?: string
    readonly launch?: BotLaunchDto
    readonly permissionMode?: string
  } {
    const name = this.validated(() => validateBotName(request.name))
    const folder = request.folder === undefined ? undefined : this.validated(() => validateBotFolder(request.folder))
    const avatar = request.avatar === undefined ? undefined : this.validated(() => validateAvatar(request.avatar))
    const avatarColor = request.avatarColor === undefined ? undefined : this.validated(() => validateAvatarColor(request.avatarColor))
    const agentPreset = request.agentPreset === undefined ? undefined : this.validated(() => validateAgentPreset(request.agentPreset))
    const permissionMode = request.permissionMode === undefined ? undefined : this.validated(() => validatePermissionMode(request.permissionMode))
    let defaults: BotLaunchDto | undefined
    try {
      defaults = normalizeLaunch(this.deps.config.defaultLaunch)
    } catch {
      defaults = undefined
    }
    let launch: BotLaunchDto | undefined = defaults
    if (request.launch !== undefined) {
      launch = this.validated(() => normalizeLaunch(request.launch, defaults))
    }
    return {
      name,
      ...(folder === undefined ? {} : { folder }),
      ...(avatar === undefined ? {} : { avatar }),
      ...(avatarColor === undefined ? {} : { avatarColor }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
      ...(launch === undefined ? {} : { launch }),
      ...(permissionMode === undefined ? {} : { permissionMode }),
    }
  }

  private validateUpdatePatch(patch: Record<string, unknown>): UpdateBotPatchDto {
    const allowed = new Set(['name', 'avatar', 'avatarColor', 'agentPreset', 'launch', 'permissionMode', 'paused', 'sidebarOrder', 'whoCanAsk'])
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) this.invalid(`patch.${key}`, 'unknown-field')
    }
    const result: Record<string, unknown> = {}
    if ('name' in patch) result.name = this.validated(() => validateBotName(patch.name))
    if ('avatar' in patch) {
      result.avatar = patch.avatar === null ? null : this.validated(() => validateAvatar(patch.avatar))
    }
    if ('avatarColor' in patch) result.avatarColor = this.validated(() => validateAvatarColor(patch.avatarColor))
    if ('agentPreset' in patch) result.agentPreset = this.validated(() => validateAgentPreset(patch.agentPreset))
    if ('launch' in patch) {
      const next = this.validated(() => normalizeLaunch(patch.launch))
      if (next === undefined) result.launch = undefined
      else result.launch = next
    }
    if ('permissionMode' in patch) result.permissionMode = this.validated(() => validatePermissionMode(patch.permissionMode))
    if ('paused' in patch) result.paused = this.validated(() => validateBoolean('paused', patch.paused))
    if ('sidebarOrder' in patch) result.sidebarOrder = this.validated(() => validateSidebarOrder(patch.sidebarOrder))
    if ('whoCanAsk' in patch) result.whoCanAsk = this.validated(() => validateWhoCanAsk(patch.whoCanAsk))
    return result as UpdateBotPatchDto
  }

  private applyBotPatch(current: BotRecord, patch: UpdateBotPatchDto, now: number): BotRecord {
    const next: Record<string, unknown> = { ...current, updatedAt: now, rev: current.rev + 1 }
    if (patch.name !== undefined) next.name = patch.name
    if ('avatar' in patch) next.avatar = patch.avatar ?? null
    if (patch.avatarColor !== undefined) next.avatarColor = patch.avatarColor
    if (patch.agentPreset !== undefined) next.agentPreset = patch.agentPreset
    if (Object.prototype.hasOwnProperty.call(patch, 'launch')) {
      if (patch.launch === undefined) delete next.launch
      else next.launch = patch.launch
    }
    if (patch.permissionMode !== undefined) next.permissionMode = patch.permissionMode
    if (patch.paused !== undefined) next.paused = patch.paused
    if (patch.sidebarOrder !== undefined) next.sidebarOrder = patch.sidebarOrder
    if (patch.whoCanAsk !== undefined) next.whoCanAsk = patch.whoCanAsk
    return next as unknown as BotRecord
  }

  private async buildSummaries(domain: DshBotsDomain, includeArchived: boolean): Promise<readonly BotSummaryDto[]> {
    const records: BotRecord[] = []
    for (const [, row] of domain.table('bots').entries()) {
      const record = row as unknown as BotRecord
      if (!includeArchived && record.archivedAt !== undefined) continue
      records.push(record)
    }
    records.sort((left, right) => {
      const leftOrder = left.sidebarOrder ?? Number.POSITIVE_INFINITY
      const rightOrder = right.sidebarOrder ?? Number.POSITIVE_INFINITY
      if (leftOrder !== rightOrder) return leftOrder - rightOrder
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt
      return left.id.localeCompare(right.id)
    })
    return Promise.all(records.map(record => this.buildSummary(domain, record)))
  }

  private async buildSummary(domain: DshBotsDomain, bot: BotRecord): Promise<BotSummaryDto> {
    const root = await this.getRoot().catch(() => undefined)
    const projection = root === undefined
      ? { memoryTopicCount: 0, skills: [] as const }
      : await readHomeProjection(root, bot.homeDir)
    const agentDisplay = await this.agentDisplayName(bot.agentPreset)
    const preview = bot.homeSessionId === undefined ? undefined : this.deps.usage?.previewOf(bot.homeSessionId)
    const counts = this.deps.activity?.countsForBot(domain, bot.id) ?? emptyCounts()
    return {
      id: bot.id,
      hostId: bot.hostId,
      name: bot.name,
      ...(bot.avatar === undefined ? {} : { avatar: bot.avatar }),
      ...(bot.avatarColor === undefined ? {} : { avatarColor: bot.avatarColor }),
      ...(projection.purpose === undefined ? {} : { purpose: projection.purpose }),
      agent: agentDisplay,
      agentPreset: bot.agentPreset,
      ...(bot.launch?.model === undefined ? {} : { model: bot.launch.model }),
      ...(bot.permissionMode === undefined ? {} : { permissionMode: bot.permissionMode }),
      ...(bot.homeSessionId === undefined ? {} : { homeSessionId: bot.homeSessionId }),
      whoCanAskCount: bot.whoCanAsk.length,
      skillsCount: projection.skills.length,
      lastActiveAt: bot.updatedAt,
      paused: bot.paused,
      counts,
      ...(preview === undefined ? {} : { lastMessagePreview: preview.text, lastMessageAt: preview.at }),
      homeDir: bot.homeDir,
      ...(bot.homeSessionState === undefined ? {} : { homeSessionState: bot.homeSessionState }),
      ...(bot.matters === undefined ? {} : { channelId: bot.matters.channelIds?.[0] }),
    }
  }

  private async buildDetail(domain: DshBotsDomain, bot: BotRecord): Promise<BotDetailDto> {
    const summary = await this.buildSummary(domain, bot)
    const root = await this.getRoot().catch(() => undefined)
    const projection = root === undefined
      ? { memoryTopicCount: 0, skills: [] as const }
      : await readHomeProjection(root, bot.homeDir)
    const whoCanAsk = bot.whoCanAsk.map(entry => ({
      kind: entry.kind,
      name: entry.name ?? entry.id,
      ...(entry.id === entry.name ? {} : { id: entry.id }),
      ...(entry.source === undefined ? {} : { source: entry.source }),
    }))
    return {
      ...summary,
      ...(projection.soulPreview === undefined ? {} : { soulPreview: projection.soulPreview }),
      memoryTopicCount: projection.memoryTopicCount,
      skills: projection.skills,
      whoCanAsk,
      ...(bot.launch === undefined ? {} : { launch: bot.launch }),
      rev: bot.rev,
      ...(bot.archivedAt === undefined ? {} : { archivedAt: bot.archivedAt }),
    }
  }

  private async agentDisplayName(presetId: string): Promise<string> {
    const cached = this.presetNames.get(presetId)
    if (cached !== undefined) return cached
    const presets = getHostService<{
      list?(): Promise<readonly { readonly id?: string; readonly name?: string }[]> | readonly { readonly id?: string; readonly name?: string }[]
    }>(this.ctx, 'agentPresets')
    let name = presetId
    if (presets !== undefined && typeof presets.list === 'function') {
      try {
        const rows = await presets.list()
        const found = rows.find(row => row.id === presetId)
        if (typeof found?.name === 'string' && found.name.length > 0) name = found.name
      } catch {
        // Preset display metadata is advisory; fall back to the id.
      }
    }
    this.presetNames.set(presetId, name)
    return name
  }

  private requireBot(domain: DshBotsDomain, botId: string): BotRecord {
    const bot = domain.table('bots').get(botId)
    if (bot === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${botId}" does not exist`, { botId })
    }
    return bot as unknown as BotRecord
  }

  private validated<T>(operation: () => T): T {
    try {
      return operation()
    } catch (error) {
      if (isBotValidationError(error)) this.invalid(error.field, error.reason)
      throw error
    }
  }

  private invalid(field: string, reason: string): never {
    throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
  }

  private rethrowValidation(error: unknown): void {
    if (isBotValidationError(error)) this.invalid(error.field, error.reason)
  }

  private async getRoot(): Promise<string> {
    if (this.rootPromise === undefined) {
      this.rootPromise = ensureBotsRoot(this.deps.config.botsRoot).catch((error: unknown) => {
        this.rootPromise = undefined
        throw error
      })
    }
    return await this.rootPromise
  }

  private indexDomain(domain: DshBotsDomain): void {
    if (this.indexedDomain !== domain) this.indexedDomain = domain
    for (const [, row] of domain.table('bots').entries()) {
      if (row.homeSessionId !== undefined) this.sessionToBot.set(row.homeSessionId, row.id)
    }
  }

  private async appendEvent(domain: DshBotsDomain, input: BotEventInput): Promise<void> {
    const eventId = `be_${randomUUID()}`
    await domain.table('bot_events').put(eventId, {
      eventId,
      botId: input.botId,
      kind: input.kind,
      at: input.at,
      actor: input.actor ?? 'owner',
      ...(input.summary === undefined ? {} : { summary: truncateText(input.summary, 1024) }),
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      ...(input.rev === undefined ? {} : { rev: input.rev }),
    })
  }

  private async bumpRevision(domain: DshBotsDomain, botId?: string): Promise<number> {
    const global = domain.global.get()
    const nextRevision = global.revision + 1
    await domain.global.set({ ...global, revision: nextRevision })
    this.emitChanged({ revision: nextRevision, scope: 'bot', ...(botId === undefined ? {} : { botId }) })
    return nextRevision
  }

  private emitChanged(payload: BotsChangedEvent): void {
    try {
      ;(this.ctx as unknown as { emit(name: string, ...args: unknown[]): void }).emit(BOTS_CHANGED_EVENT, payload)
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: changed listener failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    return await this.mutationQueue.run(operation)
  }

  private async runIdempotent<T>(
    scope: string,
    requestId: string,
    request: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    // Per-record storage keys must be path-safe; keep the logical scope and
    // requestId in the record fields and encode the physical key.
    const key = `${scope.replace(/[^a-zA-Z0-9_-]/g, '_')}_${Buffer.from(requestId, 'utf8').toString('base64url')}`
    const fingerprint = canonicalJson(request)
    const existing = this.idempotencyInflight.get(key)
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used with different parameters', {
          requestId,
          entity: scope,
        })
      }
      return await existing.promise as T
    }
    const promise = (async (): Promise<T> => {
      const cached = await this.serialize(async () => {
        const domain = await this.openDomain()
        const row = domain.table('idempotency_keys').get(key)
        if (row !== undefined && row.expiresAt > this.deps.now()) {
          if (row.fingerprint !== undefined && row.fingerprint !== fingerprint) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used with different parameters', {
              requestId,
              entity: scope,
            })
          }
          if (row.result !== undefined) return { hit: true as const, result: row.result as T }
        }
        return { hit: false as const }
      })
      if (cached.hit) return cached.result
      const result = await operation()
      await this.serialize(async () => {
        const domain = await this.openDomain()
        const now = this.deps.now()
        const ttlMs = Math.max(0, this.deps.config.retention.idempotencyDays) * 86_400_000
        await domain.table('idempotency_keys').put(key, {
          scope,
          requestId,
          createdAt: now,
          expiresAt: now + ttlMs,
          fingerprint,
          result,
        })
      })
      return result
    })()
    this.idempotencyInflight.set(key, { fingerprint, promise })
    try {
      return await promise
    } finally {
      if (this.idempotencyInflight.get(key)?.promise === promise) this.idempotencyInflight.delete(key)
    }
  }

  private async openDomain(): Promise<DshBotsDomain> {
    try {
      return await this.deps.ready
    } catch {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Matter Bots storage domain is not ready', {
        service: 'storageDomain',
      })
    }
  }
}

function existingSessionKind(
  _kind: 'created' | 'repaired',
  previousId: string | undefined,
): 'home-session/created' | 'home-session/repaired' {
  return previousId === undefined ? 'home-session/created' : 'home-session/repaired'
}

/** Build the read-only projection object exposed as `ctx.matterBotProjection`. */
export function createMatterBotProjection(registry: BotRegistry): MatterBotProjection {
  return {
    listBots: () => registry.listBots(),
    getBot: (botId: string) => registry.getBot(botId),
  }
}

export { MATTER_BOT_PROJECTION_SERVICE }
export type { BotDetailDto, BotSummaryDto, BotsSnapshotDto, CreateBotRequestDto, UpdateBotRequestDto, ArchiveBotRequestDto, RestoreBotRequestDto }
