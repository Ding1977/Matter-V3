/**
 * `dshBots` Remote service: the thin host facade for Bot and Activity reads.
 *
 * Every method requires the local owner; non-owner principals are refused
 * with `bots/forbidden` in addition to the Gateway access policy. Bot
 * lifecycle logic lives in BotRegistry; this facade only validates ownership
 * and maps service failures to RemoteError.
 */
import type { Context } from '@deepseek-ai/cordis'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  AcknowledgeGroupRequestDto,
  ActivityBoardDto,
  ActivityDetailDto,
  AnswerBlockerRequestDto,
  ArchiveBotRequestDto,
  AutomationDto,
  AutomationRunDto,
  BotDetailDto,
  BotSummaryDto,
  BotsSnapshotDto,
  CreateAutomationRequestDto,
  CreateBotRequestDto,
  CreateGroupRoomRequestDto,
  DeleteAutomationRequestDto,
  DeleteAutomationResultDto,
  GetBoardOptionsDto,
  GroupMessageDto,
  GroupRequestDto,
  GroupRoomDto,
  GroupSendResultDto,
  IngestAutomationEventRequestDto,
  ListAutomationRunsOptionsDto,
  ListAutomationsOptionsDto,
  ListGroupMessagesOptionsDto,
  ListGroupRequestsOptionsDto,
  ListWorkerRunsOptionsDto,
  RestoreBotRequestDto,
  RunAutomationRequestDto,
  SendGroupMessageRequestDto,
  UpdateAutomationRequestDto,
  UpdateBotRequestDto,
  UpdateGroupRoomRequestDto,
  WakeOutboxDto,
  WorkerRunDto,
} from '../shared/remote-types.ts'
import { BotActivity } from './activity.ts'
import { BotAutomations } from './automations.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { type ActivityExecutionReader } from './execution.ts'
import { BotGroups } from './groups.ts'
import { SerialQueue } from './queue.ts'
import { BotRegistry } from './registry.ts'
import { BotTransition } from './transition.ts'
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
    /** A Bot, Activity, or WorkerRun does not exist. */
    'bots/not-found': { readonly botId?: string; readonly activityId?: string; readonly workerRunId?: string; readonly outboxId?: string; readonly issueId?: string; readonly automationId?: string; readonly subscriptionId?: string; readonly roomId?: string; readonly messageId?: string; readonly groupRequestId?: string }
    /** An optimistic-lock revision or idempotency key conflicted. */
    'bots/conflict': { readonly rev?: number; readonly requestId?: string; readonly entity?: string; readonly issueId?: string; readonly activityId?: string; readonly automationId?: string; readonly subscriptionId?: string; readonly roomId?: string }
    /** The caller is not the local owner or lacks permission. */
    'bots/forbidden': { readonly reason?: string }
    /** A session preset is locked or a state-machine guard refused the change. */
    'bots/locked': { readonly reason?: string }
    /** The Activity is bound to Matter and must be answered there. */
    'bots/blocker-in-matter': { readonly activityId?: string }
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
  /** Shared Activity service; created locally when omitted (direct tests). */
  readonly activity?: BotActivity
  /** Shared guarded transition service; created locally when omitted. */
  readonly transition?: BotTransition
  /** Shared execution reader; created locally when omitted. */
  readonly execution?: ActivityExecutionReader
  /** Shared mutation queue for Bot and Activity serialization. */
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
  private readonly activity: BotActivity
  private readonly transition: BotTransition
  private readonly wake: BotWake
  private readonly automations: BotAutomations
  private readonly groups: BotGroups

  /**
   * @param ctx - owning Cordis context.
   * @param deps - domain readiness, clock, config, optional-service state.
   */
  constructor(ctx: Context, private readonly deps: BotAdminServiceDeps) {
    super(ctx, 'dshBots')
    const queue = deps.mutationQueue ?? new SerialQueue()
    this.activity = deps.activity ?? new BotActivity(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      ...(deps.execution === undefined ? {} : { execution: deps.execution }),
    })
    this.transition = deps.transition ?? new BotTransition(this.activity, deps.execution)
    this.wake = deps.wake ?? new BotWake(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      activity: this.activity,
    })
    this.groups = deps.groups ?? new BotGroups(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      activity: this.activity,
      wake: this.wake,
    })
    this.registry = deps.registry ?? new BotRegistry(ctx, {
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      activity: this.activity,
      mutationQueue: queue,
      ...(deps.usage === undefined ? {} : { usage: deps.usage }),
    })
    this.automations = deps.automations ?? new BotAutomations({
      ctx,
      ready: deps.ready,
      now: deps.now,
      config: deps.config,
      queue,
      activity: this.activity,
      wake: this.wake,
      enableCleanupTimer: false,
    })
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

  /** Read the derived Home board; columns derive from status plus blocker. */
  @Remote('getBoard')
  async getBoard(options?: GetBoardOptionsDto): Promise<ActivityBoardDto> {
    this.requireOwner()
    return await this.activity.getBoard(options)
  }

  /** Read one Activity detail including derived execution and recent events. */
  @Remote('getActivity')
  async getActivity(activityId: string): Promise<ActivityDetailDto> {
    this.requireOwner()
    if (typeof activityId !== 'string' || activityId.length === 0 || activityId.length > 200) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid activityId: invalid', {
        field: 'activityId',
        reason: 'invalid',
      })
    }
    return await this.activity.getActivityDetail(activityId)
  }

  /** Answer an unbound Activity's human blocker as the local owner. */
  @Remote('answerBlocker')
  async answerBlocker(request: AnswerBlockerRequestDto): Promise<ActivityDetailDto> {
    this.requireOwner()
    return await this.transition.answerBlocker(request)
  }

  /** List worker runs filtered by Bot or Activity, newest first. */
  @Remote('listWorkerRuns')
  async listWorkerRuns(options?: ListWorkerRunsOptionsDto): Promise<readonly WorkerRunDto[]> {
    this.requireOwner()
    const domain = await this.openDomain()
    const botId = options?.botId
    const activityId = options?.activityId
    const rows: WorkerRunDto[] = []
    for (const [, row] of domain.table('worker_runs').entries()) {
      const run = row as unknown as WorkerRunRecord
      if (botId !== undefined && run.botId !== botId) continue
      if (activityId !== undefined && run.activityId !== activityId) continue
      rows.push(workerRunDto(run))
    }
    rows.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.workerRunId.localeCompare(right.workerRunId))
    return rows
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

  /** List bounded Automation run history newest-first. */
  @Remote('listAutomationRuns')
  async listAutomationRuns(options?: ListAutomationRunsOptionsDto): Promise<readonly AutomationRunDto[]> {
    this.requireOwner()
    return await this.automations.listAutomationRuns(options)
  }

  /** Ingress one webhook event through the host extension point (owner-only; idempotent on `<subscriptionId>:<eventSeq>`). */
  @Remote('ingestAutomationEvent')
  async ingestAutomationEvent(request: IngestAutomationEventRequestDto): Promise<AutomationRunDto> {
    this.requireOwner()
    return await this.automations.handleWebhookEvent(request)
  }

  /** List owner-visible group rooms. */
  @Remote('listGroupRooms')
  async listGroupRooms(): Promise<readonly GroupRoomDto[]> {
    this.requireOwner()
    return await this.groups.listRooms()
  }

  /** Read one group room by id. */
  @Remote('getGroupRoom')
  async getGroupRoom(roomId: string): Promise<GroupRoomDto> {
    this.requireOwner()
    return await this.groups.getRoom(roomId)
  }

  /** Create one group room; owner-only and `requestId` idempotent. */
  @Remote('createGroupRoom')
  async createGroupRoom(request: CreateGroupRoomRequestDto): Promise<GroupRoomDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.activity.validateRequestId(request.requestId)
    const fingerprint = {
      name: request.name,
      memberBotIds: request.memberBotIds,
      channelId: request.channelId,
      settings: request.settings,
    }
    return await this.activity.runIdempotent('remote:group.createRoom', requestId, fingerprint, async () =>
      await this.groups.createRoom({
        name: request.name,
        memberBotIds: request.memberBotIds,
        ...(request.channelId === undefined ? {} : { channelId: request.channelId }),
        ...(request.settings === undefined ? {} : { settings: request.settings }),
      }))
  }

  /** Update one group room with optimistic locking and `requestId` idempotency. */
  @Remote('updateGroupRoom')
  async updateGroupRoom(request: UpdateGroupRoomRequestDto): Promise<GroupRoomDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.activity.validateRequestId(request.requestId)
    const fingerprint = { roomId: request.roomId, patch: request.patch, expectedRev: request.expectedRev }
    return await this.activity.runIdempotent('remote:group.updateRoom', requestId, fingerprint, async () =>
      await this.groups.updateRoom({
        roomId: request.roomId,
        patch: request.patch,
        ...(request.expectedRev === undefined ? {} : { expectedRev: request.expectedRev }),
      }))
  }

  /** List messages in one group room, oldest first. */
  @Remote('listGroupMessages')
  async listGroupMessages(options: ListGroupMessagesOptionsDto): Promise<readonly GroupMessageDto[]> {
    this.requireOwner()
    if (typeof options !== 'object' || options === null) invalidField('options', 'must-be-object')
    return await this.groups.listMessages(options)
  }

  /** Send one owner-authored group message; `requestId` idempotent. */
  @Remote('sendGroupMessage')
  async sendGroupMessage(request: SendGroupMessageRequestDto): Promise<GroupSendResultDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.activity.validateRequestId(request.requestId)
    const fingerprint = {
      roomId: request.roomId,
      text: request.text,
      mentions: request.mentions,
      followUps: request.followUps,
      threadId: request.threadId,
      replyTo: request.replyTo,
    }
    return await this.activity.runIdempotent('remote:group.sendMessage', requestId, fingerprint, async () =>
      await this.groups.sendMessage({
        roomId: request.roomId,
        author: { kind: 'owner', id: 'owner', name: 'Owner' },
        text: request.text,
        ...(request.mentions === undefined ? {} : { mentions: request.mentions }),
        ...(request.followUps === undefined ? {} : { followUps: request.followUps }),
        ...(request.threadId === undefined ? {} : { threadId: request.threadId }),
        ...(request.replyTo === undefined ? {} : { replyTo: request.replyTo }),
      }))
  }

  /** List group requests, newest updated first. */
  @Remote('listGroupRequests')
  async listGroupRequests(options?: ListGroupRequestsOptionsDto): Promise<readonly GroupRequestDto[]> {
    this.requireOwner()
    if (options !== undefined && (typeof options !== 'object' || options === null)) invalidField('options', 'must-be-object')
    return await this.groups.listRequests({
      ...(options?.roomId === undefined ? {} : { roomId: options.roomId }),
      ...(options?.state === undefined ? {} : { state: options.state }),
      ...(options?.limit === undefined ? {} : { limit: options.limit }),
    })
  }

  /** Acknowledge a group request result as the local owner; `requestId` idempotent. */
  @Remote('acknowledgeGroupRequest')
  async acknowledgeGroupRequest(request: AcknowledgeGroupRequestDto): Promise<GroupRequestDto> {
    this.requireOwner()
    if (typeof request !== 'object' || request === null) invalidField('request', 'must-be-object')
    const requestId = this.activity.validateRequestId(request.requestId)
    const fingerprint = { groupRequestId: request.groupRequestId, result: request.result }
    return await this.activity.runIdempotent('remote:group.acknowledgeRequest', requestId, fingerprint, async () =>
      await this.groups.acknowledgeRequest(request.groupRequestId, {
        ...(request.result === undefined ? {} : { result: request.result }),
      }))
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
