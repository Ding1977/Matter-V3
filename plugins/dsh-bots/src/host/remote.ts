/**
 * `dshBots` Remote service: the thin owner-only host facade for Bots.
 *
 * Every method requires the local owner; non-owner principals are refused
 * with `bots/forbidden` in addition to the Gateway access policy. R3 removed
 * `getBoard`/`getActivity`/`answerBlocker` (board and detail live in Matter
 * via ui-matter) and added controlled Matter issue writes (`assignIssue`,
 * `setIssueStatus`, `addIssueComment`) plus `listIssueIntents`. R5 removed the
 * self-built group message/request/send methods, the four group room CRUD
 * methods, `listAutomationRuns`, and `ingestAutomationEvent`; the read-only
 * `listChannelLinks` projects the room↔Agent Channel mapping. The secondary
 * state/ask pair (`listIssueStates`, `answerAsk`) reads and answers Matter
 * `bots/*` timeline events; a first successful answer wakes the owning Bot
 * through BotWake. Bot lifecycle logic lives in BotRegistry and this facade
 * only validates and maps failures.
 */
import type { Context } from '@deepseek-ai/cordis'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import { BOTS_CHANGED_EVENT } from '../shared/constants.ts'
import type {
  ArchiveBotRequestDto,
  AutomationDto,
  AutomationRunDto,
  BotDetailDto,
  BotsChangedEvent,
  BotSummaryDto,
  BotsSnapshotDto,
  ChannelLinkDto,
  CreateAutomationRequestDto,
  CreateBotRequestDto,
  DeleteAutomationRequestDto,
  DeleteAutomationResultDto,
  ListAutomationsOptionsDto,
  ListWorkerRunsOptionsDto,
  RestoreBotRequestDto,
  RunAutomationRequestDto,
  UpdateAutomationRequestDto,
  UpdateBotRequestDto,
  WakeOutboxDto,
  WorkerRunDto,
  AssignIssueRequestDto,
  SetIssueStatusRequestDto,
  AddIssueCommentRequestDto,
  IssueWriteResultDto,
  IssueIntentDto,
  ListIssueIntentsOptionsDto,
  AnswerAskRequestDto,
  AnswerAskResultDto,
  IssueSecondaryStateDto,
} from '../shared/remote-types.ts'
import { BotMatter } from './matter.ts'
import { composeIssueSecondaryStates, resolveIssueBotId } from './secondary-state.ts'
import { truncateSummaryBytes } from './text.ts'
import { BotAutomations } from './automations.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { BotsStore } from './store.ts'
import { BotGroups } from './groups.ts'
import { SerialQueue } from './queue.ts'
import { BotRegistry } from './registry.ts'
import { BotWake } from './wake.ts'
import { workerRunDto, type WorkerRunRecord } from './worker.ts'
import type { OptionalServiceName, OptionalServices } from './services.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** `dshBots` Remote facade backed by the open `dsh_bots` domain. */
    dshBots: BotAdminService
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Request parameters failed validation. */
    'bots/invalid': { readonly field?: string; readonly reason?: string }
    /** A Bot, WorkerRun, or Matter issue does not exist. */
    'bots/not-found': { readonly botId?: string; readonly workerRunId?: string; readonly outboxId?: string; readonly issueId?: string; readonly automationId?: string; readonly subscriptionId?: string; readonly roomId?: string; readonly messageId?: string; readonly groupRequestId?: string }
    /** An optimistic-lock revision or idempotency key conflicted. */
    'bots/conflict': { readonly rev?: number; readonly requestId?: string; readonly entity?: string; readonly issueId?: string; readonly automationId?: string; readonly subscriptionId?: string; readonly roomId?: string }
    /** The caller is not the local owner or lacks permission. */
    'bots/forbidden': { readonly reason?: string }
    /** A session preset is locked or a state-machine guard refused the change. */
    'bots/locked': { readonly reason?: string }
    /** A retired predecessor of `answerBlocker`; kept for code compatibility and unused. */
    'bots/blocker-in-matter': { readonly issueId?: string }
    /** Startup, Home session, or a required service is not ready. */
    'bots/not-ready': { readonly service?: string; readonly reason?: string; readonly credentialRef?: string }
    /** The Home session is missing or archived and could not be repaired. */
    'bots/home-session-unavailable': { readonly botId?: string }
    /** A concurrency, depth, or chain budget limit was exceeded. */
    'bots/limit-exceeded': { readonly reason?: string }
    /** Token or cost budget was exceeded. */
    'bots/budget-exceeded': { readonly reason?: string }
    /** A Matter or Orca upstream call failed transiently. */
    'bots/upstream-unavailable': { readonly causeCode?: string; readonly reason?: string }
    /** The delivery or job is waiting in the dead-letter queue. */
    'bots/dead-letter': { readonly reason?: string }
    /** A retired R1/R3 method has no v1 implementation. */
    'bots/removed': { readonly method?: string }
  }
}

/** Host services supplied to the `dshBots` Remote facade. */
export interface BotAdminServiceDeps {
  /** Resolves with the open `dsh_bots` domain. */
  readonly ready: Promise<DshBotsDomain>
  /** Clock override for deterministic hosts and tests. */
  readonly now: () => number
  /** Resolved plugin configuration. */
  readonly config: Config
  /** Live availability of optional host services. */
  readonly optionalServices: OptionalServices
  /** Shared BotRegistry when apply also exposes `matterBotProjection`. */
  readonly registry?: BotRegistry
  /** Shared session-layer store; created locally when omitted (direct tests). */
  readonly store?: BotsStore
  /** Shared Matter issue-write bridge; created locally when omitted (direct tests). */
  readonly matter?: BotMatter
  /** Shared mutation queue for Bot/revision serialization. */
  readonly mutationQueue?: SerialQueue
  /** Optional usage preview provider for Bot summaries. */
  readonly usage?: { previewOf(sessionId: string): { readonly text: string; readonly at: number } | undefined }
  /** Shared wake outbox service for manual replay; created locally when omitted (direct tests). */
  readonly wake?: BotWake
  /** Shared Automations service; created locally when omitted (direct tests). */
  readonly automations?: BotAutomations
  /** Shared BotGroups service; created locally when omitted (direct tests). */
  readonly groups?: BotGroups
}

/** Throw one stable validation error for a Remote request field. */
function invalidField(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

/** Remote namespace `dshBots` backed by the plugin's durable domain. */
export class BotAdminService extends TypertRemoteService {
  private readonly registry: BotRegistry
  private readonly store: BotsStore
  private readonly matter: BotMatter
  private readonly wake: BotWake
  private readonly automations: BotAutomations
  private readonly groups: BotGroups
  /** Open `subscribeChanges` streams; fed by the single Host `dshBots/changed` event. */
  private readonly changeListeners = new Set<(event: BotsChangedEvent) => void>()

  /**
   * @param ctx - owning Cordis context.
   * @param deps - domain readiness, clock, config, optional-service state.
   */
  constructor(ctx: Context, private readonly deps: BotAdminServiceDeps) {
    super(ctx, 'dshBots')
    const listenChanged = (ctx as unknown as {
      on(name: string, listener: (payload: BotsChangedEvent) => void): (() => void) | void
    }).on(BOTS_CHANGED_EVENT, (payload) => {
      for (const listener of [...this.changeListeners]) {
        try {
          listener(payload)
        } catch {
          // A broken subscriber stream must never block the writer or other streams.
        }
      }
    })
    ctx.effect(() => () => {
      if (typeof listenChanged === 'function') listenChanged()
      this.changeListeners.clear()
    }, 'dsh-bots: change stream listeners')
    const queue = deps.mutationQueue ?? new SerialQueue()
    this.store = deps.store ?? new BotsStore(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
    })
    this.matter = deps.matter ?? new BotMatter(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      store: this.store,
      wake: deps.wake,
    })
    this.wake = deps.wake ?? new BotWake(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      store: this.store,
    })
    this.groups = deps.groups ?? new BotGroups(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      store: this.store,
    })
    this.registry = deps.registry ?? new BotRegistry(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      store: this.store,
      mutationQueue: queue,
      ...(deps.usage === undefined ? {} : { usage: deps.usage }),
    })
    this.automations = deps.automations ?? new BotAutomations({
      ctx,
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      store: this.store,
      wake: this.wake,
      enableCleanupTimer: false,
    })
  }

  /**
   * Stream future Bots changes as the local owner: first the current global
   * revision baseline, then every `dshBots/changed` notification (bot,
   * activity, worker, or group scope; ids and scope only, never bodies).
   * Other packages and UI surfaces subscribe through this strict owner-only
   * Remote stream; the Host Cordis event stays the single change source.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns baseline followed by live change notifications.
   */
  @Remote({ mode: 'stream' })
  subscribeChanges(signal: AbortSignal): AsyncIterable<BotsChangedEvent> {
    this.requireOwner()
    return this.changeStream(signal)
  }

  private async *changeStream(signal: AbortSignal): AsyncGenerator<BotsChangedEvent> {
    const queue: BotsChangedEvent[] = []
    let wake: (() => void) | undefined
    let closed = false
    const listener = (event: BotsChangedEvent): void => {
      queue.push(event)
      wake?.()
      wake = undefined
    }
    const onAbort = (): void => {
      closed = true
      wake?.()
      wake = undefined
    }
    this.changeListeners.add(listener)
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const domain = await this.openDomain()
      if (!closed && !signal.aborted) {
        yield { revision: domain.global.get().revision, scope: 'bot' }
      }
      while (!closed && !signal.aborted) {
        const next = queue.shift()
        if (next === undefined) {
          await new Promise<void>((resolve) => { wake = resolve })
          continue
        }
        yield next
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.changeListeners.delete(listener)
    }
  }

  /** Read the sidebar and Bots-list snapshot. */
  @Remote('getBotsSnapshot')
  async getBotsSnapshot(): Promise<BotsSnapshotDto> {
    this.requireOwner()
    return await this.registry.getSnapshot()
  }

  /** Read one Bot detail; missing Bots reject with `bots/not-found`. */
  @Remote('getBot')
  async getBot(botId: string): Promise<BotDetailDto> {
    this.requireOwner()
    return await this.registry.getBot(botId)
  }

  /** List worker runs filtered by Bot, Matter issue, or WorkerRun, newest first. */
  @Remote('listWorkerRuns')
  async listWorkerRuns(options?: ListWorkerRunsOptionsDto): Promise<readonly WorkerRunDto[]> {
    this.requireOwner()
    const domain = await this.openDomain()
    const botId = options?.botId
    const issueId = options?.issueId
    const workerRunId = options?.workerRunId
    const rows: WorkerRunDto[] = []
    for (const [, row] of domain.table('worker_runs').entries()) {
      const run = row as unknown as WorkerRunRecord
      if (botId !== undefined && run.botId !== botId) continue
      if (issueId !== undefined && run.issueId !== issueId) continue
      if (workerRunId !== undefined && run.workerRunId !== workerRunId) continue
      rows.push(workerRunDto(run))
    }
    rows.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.workerRunId.localeCompare(right.workerRunId))
    const limit = options?.limit !== undefined && Number.isInteger(options.limit) && options.limit > 0
      ? Math.min(200, options.limit)
      : rows.length
    return rows.slice(0, limit)
  }

  /** Map one Bot to a Matter issue assignee (or clear/replace assignees) with optimistic locking. */
  @Remote('assignIssue')
  async assignIssue(request: AssignIssueRequestDto): Promise<IssueWriteResultDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.store.validateRequestId(request.requestId)
    const result = await this.matter.assignIssue({
      issueId: request.issueId,
      requestId,
      ...(request.memberIds === undefined ? {} : { memberIds: request.memberIds }),
      ...(request.toBotId === undefined ? {} : { toBotId: request.toBotId }),
      ...(request.clear === undefined ? {} : { clear: request.clear }),
      ...(request.expectedRev === undefined ? {} : { expectedRev: request.expectedRev }),
      ...(request.botId === undefined ? {} : { botId: request.botId }),
    })
    return issueWriteResultDto(result)
  }

  /** Change one issue's status through the Bots gate mapping and `baseRev` lock. */
  @Remote('setIssueStatus')
  async setIssueStatus(request: SetIssueStatusRequestDto): Promise<IssueWriteResultDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.store.validateRequestId(request.requestId)
    const result = await this.matter.setIssueStatus({
      issueId: request.issueId,
      requestId,
      status: request.status,
      baseRev: request.baseRev,
      ...(request.noDeliverableReason === undefined ? {} : { noDeliverableReason: request.noDeliverableReason }),
      ...(request.botId === undefined ? {} : { botId: request.botId }),
      ...(request.force === undefined ? {} : { force: request.force }),
      ...(request.forceReason === undefined ? {} : { forceReason: request.forceReason }),
    })
    return issueWriteResultDto(result)
  }

  /** Add one issue comment as a controlled Bot write (`requestId` idempotent). */
  @Remote('addIssueComment')
  async addIssueComment(request: AddIssueCommentRequestDto): Promise<IssueWriteResultDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.store.validateRequestId(request.requestId)
    const result = await this.matter.addIssueComment({
      issueId: request.issueId,
      requestId,
      md: request.md,
      ...(request.botId === undefined ? {} : { botId: request.botId }),
    })
    return issueWriteResultDto(result)
  }

  /**
   * List per-issue secondary states (`working`/`waiting`/`needs_you`/`reviewing`)
   * from Matter's `listBotStates`, composed with the owning Bot identity and
   * live non-terminal WorkerRun reference from the local `dsh_bots` domain.
   * Matter order (most recent bot activity first) is preserved; the cap is 100.
   * An unconfigured Matter backend degrades to an empty list.
   * @returns wire rows for the Bots summary/panels.
   */
  @Remote('listIssueStates')
  async listIssueStates(): Promise<readonly IssueSecondaryStateDto[]> {
    this.requireOwner()
    return await this.readIssueStates()
  }

  /** Shared read path for `listIssueStates` and the pre-answer Bot hint. */
  private async readIssueStates(): Promise<readonly IssueSecondaryStateDto[]> {
    const domain = await this.openDomain()
    if (!this.matter.isConfigured()) return []
    let states
    try {
      states = await this.matter.listBotStates({ limit: 100 })
    } catch (error) {
      if (error instanceof RemoteError && error.code === BOT_ERROR_CODES.notReady) return []
      throw error
    }
    return composeIssueSecondaryStates(states, domain)
  }

  /**
   * Answer one open `bots/ask` as the local owner through Matter's `answerAsk`.
   * On a successful answer the owning Bot is woken with a bounded
   * `question-answered` digest keyed by answer occurrence
   * (`answer:<issueId>:<askId>:<answeredAt>`, falling back to the pre-answer
   * ask's `askedAt`, then `answer:<issueId>:<askId>`): a same-`requestId`
   * replay or an already-answered rejection keeps the key stable, while a new
   * answer to a re-asked `askId` gets a new key and a new wake. Wake failures
   * never fail the answer. A duplicate answer returns Matter's
   * `{ok:false, code:'ask-already-answered', answeredAt}` unchanged.
   * @param request - requestId, issue, ask, choices and/or text.
   * @returns Matter's answer outcome mapped onto the wire DTO.
   */
  @Remote('answerAsk')
  async answerAsk(request: AnswerAskRequestDto): Promise<AnswerAskResultDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.store.validateRequestId(request.requestId)
    if (typeof request.issueId !== 'string' || request.issueId.trim().length === 0) invalidField('issueId', 'required')
    if (typeof request.askId !== 'string' || request.askId.trim().length === 0) invalidField('askId', 'required')
    if (request.choices !== undefined && (!Array.isArray(request.choices) || request.choices.some(item => typeof item !== 'string' || item.trim().length === 0))) {
      invalidField('choices', 'must-be-string-array')
    }
    if (request.text !== undefined && typeof request.text !== 'string') invalidField('text', 'must-be-string')
    // Read the pre-answer state so the Bot fallback still sees `ask.askedBy`
    // (Matter drops an answered ask from `listBotStates`) and the state actor.
    let wakeHint: { readonly actorId?: string; readonly askedBy?: string; readonly askedAt?: number } = {}
    try {
      const before = await this.readIssueStates().catch(() => [])
      const state = before.find(item => item.issueId === request.issueId)
      wakeHint = {
        ...(state?.actorId === undefined ? {} : { actorId: state.actorId }),
        ...(state?.ask?.askedBy === undefined ? {} : { askedBy: state.ask.askedBy }),
        ...(state?.ask?.askedAt === undefined ? {} : { askedAt: state.ask.askedAt }),
      }
    } catch {
      // Pre-answer lookup is advisory; wake falls back to worker_runs.
    }
    const result = await this.matter.answerAsk({
      requestId,
      issueId: request.issueId,
      askId: request.askId,
      ...(request.choices === undefined ? {} : { choices: request.choices }),
      ...(request.text === undefined ? {} : { text: request.text }),
    })
    if (result.ok) {
      await this.wakeAnsweredBot(request.issueId, request.askId, request.choices, request.text, wakeHint, result.answeredAt)
    }
    return {
      ok: result.ok,
      ...(result.code === undefined ? {} : { code: result.code }),
      ...(result.answeredAt === undefined ? {} : { answeredAt: result.answeredAt }),
    }
  }

  /** List Matter write intents recorded in `matter_intents`, in creation order. */
  @Remote('listIssueIntents')
  async listIssueIntents(options?: ListIssueIntentsOptionsDto): Promise<readonly IssueIntentDto[]> {
    this.requireOwner()
    const rows = await this.matter.listIntents({
      ...(options?.issueId === undefined ? {} : { issueId: options.issueId }),
      ...(options?.state === undefined ? {} : { state: options.state as never }),
      ...(options?.kind === undefined ? {} : { kind: options.kind }),
    })
    return rows.map(intentDto)
  }

  /** Replay one sent/dead wake outbox row as the local owner. */
  @Remote('retryOutbox')
  async retryOutbox(outboxId: string): Promise<WakeOutboxDto> {
    this.requireOwner()
    if (typeof outboxId !== 'string' || outboxId.length === 0 || outboxId.length > 200) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid outboxId: invalid', {
        field: 'outboxId',
        reason: 'invalid',
      })
    }
    return await this.wake.retryOutbox(outboxId)
  }

  /** List Automations visible to the local owner, optionally filtered by Bot. */
  @Remote('listAutomations')
  async listAutomations(options?: ListAutomationsOptionsDto): Promise<readonly AutomationDto[]> {
    this.requireOwner()
    return await this.automations.listAutomations(options)
  }

  /** Read one Automation with its bounded recent run history. */
  @Remote('getAutomation')
  async getAutomation(automationId: string): Promise<AutomationDto> {
    this.requireOwner()
    return await this.automations.getAutomation(automationId)
  }

  /** Create one Automation; owner-only and `requestId` idempotent. */
  @Remote('createAutomation')
  async createAutomation(request: CreateAutomationRequestDto): Promise<AutomationDto> {
    this.requireOwner()
    return await this.automations.createAutomation(request)
  }

  /** Update one Automation with optimistic locking and `requestId` idempotency. */
  @Remote('updateAutomation')
  async updateAutomation(request: UpdateAutomationRequestDto): Promise<AutomationDto> {
    this.requireOwner()
    return await this.automations.updateAutomation(request)
  }

  /** Delete one Automation; owner-only and `requestId` idempotent. */
  @Remote('deleteAutomation')
  async deleteAutomation(request: DeleteAutomationRequestDto): Promise<DeleteAutomationResultDto> {
    this.requireOwner()
    return await this.automations.deleteAutomation(request)
  }

  /** Run one Automation immediately as the local owner. */
  @Remote('runAutomation')
  async runAutomation(request: RunAutomationRequestDto): Promise<AutomationRunDto> {
    this.requireOwner()
    return await this.automations.runAutomation(request)
  }

  /**
   * List the room↔Agent Channel mapping and room policy for the Bots
   * `ChannelLinkTab`; group messages/requests live in Matter Agent Channel.
   */
  @Remote('listChannelLinks')
  async listChannelLinks(): Promise<readonly ChannelLinkDto[]> {
    this.requireOwner()
    return await this.groups.listChannelLinks()
  }

  /** Create one Bot, its home directory, and its Home session when available. */
  @Remote('createBot')
  async createBot(request: CreateBotRequestDto): Promise<BotSummaryDto> {
    this.requireOwner()
    return await this.registry.createBot(request)
  }

  /** Update editable Bot fields with optimistic locking and request idempotency. */
  @Remote('updateBot')
  async updateBot(request: UpdateBotRequestDto): Promise<BotDetailDto> {
    this.requireOwner()
    return await this.registry.updateBot(request)
  }

  /** Ensure the Bot has a live Home session, creating or repairing it when needed. */
  @Remote('ensureHomeSession')
  async ensureHomeSession(botId: string): Promise<BotDetailDto> {
    this.requireOwner()
    return await this.registry.ensureHomeSession(botId)
  }

  /** Archive one Bot; files and history are kept. */
  @Remote('archiveBot')
  async archiveBot(request: ArchiveBotRequestDto): Promise<BotDetailDto> {
    this.requireOwner()
    return await this.registry.archiveBot(request)
  }

  /** Restore one archived Bot to the visible list. */
  @Remote('restoreBot')
  async restoreBot(request: RestoreBotRequestDto): Promise<BotDetailDto> {
    this.requireOwner()
    return await this.registry.restoreBot(request)
  }

  /**
   * Report whether an optional host service is mounted right now.
   * @param service - optional service name from `OPTIONAL_SERVICES`.
   * @returns true while that service is available to the plugin.
   */
  hasOptionalService(service: OptionalServiceName): boolean {
    return this.deps.optionalServices.isAvailable(service)
  }

  /**
   * Wake the Bot that owns one issue after a successful ask answer. The owning
   * Bot resolves through the same fallback as `listIssueStates` (`actorId` from
   * the issue's Matter state, latest `worker_runs`, then `ask.askedBy`); an
   * unknown Bot skips the wake, and an enqueue failure is logged without
   * failing the answer. The idempotency key identifies this answer occurrence
   * by `answeredAt` (or the pre-answer ask's `askedAt` when Matter omits it),
   * so the outbox's permanent key dedupe suppresses replays and duplicate
   * answers without dropping a second answer to a re-asked `askId`.
   */
  private async wakeAnsweredBot(
    issueId: string,
    askId: string,
    choices: readonly string[] | undefined,
    text: string | undefined,
    hint: { readonly actorId?: string; readonly askedBy?: string; readonly askedAt?: number },
    answeredAt?: number,
  ): Promise<void> {
    try {
      const domain = await this.openDomain()
      const botId = resolveIssueBotId(domain, {
        issueId,
        ...(hint.actorId === undefined ? {} : { actorId: hint.actorId }),
        ...(hint.askedBy === undefined ? {} : { askedBy: hint.askedBy }),
      })
      if (botId.length === 0) {
        this.logBot('warn', `dsh-bots answerAsk: no Bot resolved for issue ${issueId}; skipping wake`)
        return
      }
      const summary = [
        ...(choices === undefined ? [] : [`选项=${choices.join(',')}`]),
        ...(text === undefined ? [] : [`文字=${text}`]),
      ].join('；')
      const fact = truncateSummaryBytes(`老板已回答：${summary.length === 0 ? '（无内容）' : summary}`, 280)
      const occurrence = answeredAt ?? hint.askedAt
      await this.wake.enqueue({
        botId,
        issueId,
        kind: 'question-answered',
        idempotencyKey: occurrence === undefined ? `answer:${issueId}:${askId}` : `answer:${issueId}:${askId}:${occurrence}`,
        digestItem: {
          issueId,
          kind: 'bots/answer',
          fact,
          requiredAction: '读取该工单的最新 bots/answer 与状态后继续。',
        },
      })
    } catch (error) {
      this.logBot('warn', `dsh-bots answerAsk: wake enqueue failed for ${issueId}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  /** Best-effort log through the Cordis logger; never throws. */
  private logBot(level: 'warn' | 'info' | 'debug', message: string): void {
    try {
      const logger = this.ctx.logger
      if (level === 'warn') logger?.warn?.(message)
      else if (level === 'info') logger?.info?.(message)
      else logger?.debug?.(message)
    } catch {
      // Logging must never fail a Remote call.
    }
  }

  /** Local-owner-only default: a non-owner principal never reaches storage. */
  private requireOwner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError(BOT_ERROR_CODES.forbidden, 'only the local owner may call dshBots', {
        reason: 'not-owner',
      })
    }
  }

  /** Await storage readiness and map open failures to `bots/not-ready`. */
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

/** Project one controlled write result to the wire DTO. */
function issueWriteResultDto(result: {
  readonly issue: { readonly id: string; readonly status: string; readonly rev: number; readonly assignees?: readonly string[] }
  readonly intent: { readonly intentId: string; readonly state: string }
  readonly duplicate: boolean
  readonly gate?: { readonly allowed: boolean; readonly code: string; readonly reason: string }
}): IssueWriteResultDto {
  return {
    issue: {
      issueId: result.issue.id,
      status: result.issue.status,
      rev: result.issue.rev,
      ...(result.issue.assignees === undefined ? {} : { assignees: result.issue.assignees }),
    },
    intentId: result.intent.intentId,
    intentState: result.intent.state,
    duplicate: result.duplicate,
    ...(result.gate === undefined ? {} : { gate: { allowed: result.gate.allowed, code: result.gate.code, reason: result.gate.reason } }),
  }
}

/** Project one persisted intent row to the wire DTO. */
function intentDto(row: {
  readonly intentId: string
  readonly kind: string
  readonly state: string
  readonly attempts: number
  readonly issueId?: string
  readonly requestId?: string
  readonly sourceId?: string
  readonly baseRev?: number
  readonly commentId?: string
  readonly resultSummary?: string
  readonly errorCode?: string
  readonly errorSummary?: string
  readonly createdAt: number
  readonly updatedAt: number
}): IssueIntentDto {
  return {
    intentId: row.intentId,
    kind: row.kind,
    state: row.state as IssueIntentDto['state'],
    attempts: row.attempts,
    ...(row.issueId === undefined ? {} : { issueId: row.issueId }),
    ...(row.requestId === undefined ? {} : { requestId: row.requestId }),
    ...(row.sourceId === undefined ? {} : { sourceId: row.sourceId }),
    ...(row.baseRev === undefined ? {} : { baseRev: row.baseRev }),
    ...(row.commentId === undefined ? {} : { commentId: row.commentId }),
    ...(row.resultSummary === undefined ? {} : { resultSummary: row.resultSummary }),
    ...(row.errorCode === undefined ? {} : { errorCode: row.errorCode }),
    ...(row.errorSummary === undefined ? {} : { errorSummary: row.errorSummary }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}
