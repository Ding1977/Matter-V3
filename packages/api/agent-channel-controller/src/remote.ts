/**
 * Matter Remote gateway surface for Agent Channels.
 *
 * Every call resolves the current invocation principal and delegates to the
 * synchronous channel domain, which enforces workspace role, channel
 * participation, channel-owner rules and lease/idempotency fencing. This
 * controller exposes human/member operations only; Worker lease settlement
 * RPCs stay on the restricted Bearer `channel.work` transport.
 *
 * @module @matter/agent-channel-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { ChannelError, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import type { MatterMemberPrincipal } from "@matter/identity"
import type { IssueRecord } from "@matter/storage"
import type {
  AddParticipantRequest,
  AlertIdRequest,
  ApprovalDto,
  ChannelDetailDto,
  CreateChannelRequest,
  ChannelDto,
  CursorDto,
  DecideApprovalRequest,
  DispatcherHealthDto,
  HandoffControlRequest,
  HandoffDto,
  LinkDocumentRequest,
  LinkIssueRequest,
  ListLimitOptionsDto,
  MessageDto,
  MessagePageDto,
  MessageReadOptionsDto,
  ParticipantDto,
  PostMessageRequest,
  PromoteHandoffRequest,
  PromoteHandoffResultDto,
  PromotedIssueDto,
  RegisterWebhookRequest,
  RemoveParticipantRequest,
  RequestHandoffRequest,
  RetryHandoffRequest,
  SetParticipantRoleRequest,
  SetWebhookEnabledRequest,
  SubmitHandoffResultDto,
  UpdatePolicyRequest,
  UpdateWebhookRequest,
  WebhookAlertDto,
  WebhookDeliveryDto,
  WebhookDeliveryRequest,
  WebhookDto,
  WebhookIdRequest,
  WebhookRegistrationDto,
} from "./dto.ts"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** A channel-domain refusal; `domainCode` is the stable ChannelError code (for example `channel/lease-invalid`). */
    "channel/failure": { readonly domainCode: string }
  }
}

/** Resolves the Matter member behind one gateway invocation; undefined means unauthenticated/unknown. */
export type AgentChannelCallerResolver = (invocation: Context["invocation"]) => ChannelMember | undefined

/** Channel-domain actions that a non-empty PAT scope list may restrict. */
type ChannelAction = "channel.read" | "channel.post" | "channel.manage"

/** Workspace actions that gate the optional project-reference methods. */
type ProjectAction = "issue.write" | "document.write"

/** Remote namespace `matterChannels` backed by one AgentChannelService. */
export class AgentChannelRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - bound channel domain for the configured workspace.
   * @param resolveCaller - gateway principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: AgentChannelService,
    private readonly resolveCaller: AgentChannelCallerResolver,
  ) {
    super(ctx, "matterChannels")
  }

  /** List channels the caller participates in. */
  @Remote("list")
  async list(): Promise<readonly ChannelDto[]> {
    return translate(() => this.service.listChannels(this.member("channel.read")))
  }

  /** Open one participating channel with its bounded read models. */
  @Remote("get")
  async get(channelId: string): Promise<ChannelDetailDto> {
    return translate(() => {
      const actor = this.member("channel.read")
      const visible = this.service.getChannel(actor, channelId)
      let dispatcherHealth: DispatcherHealthDto | undefined
      if (this.scopesAllow("channel.manage")) {
        try { dispatcherHealth = this.service.getDispatcherHealth(actor, channelId) } catch (error) {
          if (!(error instanceof ChannelError) || error.code !== "channel/forbidden") throw error
        }
      }
      return {
        channel: visible.channel,
        participants: visible.participants,
        handoffs: this.service.listHandoffs(actor, channelId),
        usage: this.service.listUsage(actor, channelId),
        approvals: this.service.listApprovals(actor, channelId),
        webhooks: this.service.listWebhooks(actor, channelId),
        webhookDeliveries: this.service.listWebhookDeliveries(actor, channelId),
        webhookAlerts: this.service.listWebhookAlerts(actor, channelId),
        workers: this.service.listWorkers(actor, channelId),
        ...(dispatcherHealth === undefined ? {} : { dispatcherHealth }),
      }
    })
  }

  /** Read up to 100 messages from a cursor; this advances only the calling member's read cursor. */
  @Remote("readMessages")
  async readMessages(channelId: string, options?: MessageReadOptionsDto): Promise<MessagePageDto> {
    return translate(() => this.service.readMessages(this.member("channel.read"), channelId, options ?? {}))
  }

  /** Read one handoff visible to a channel participant. */
  @Remote("getHandoff")
  async getHandoff(handoffId: string): Promise<HandoffDto> {
    return translate(() => this.service.getHandoff(this.member("channel.read"), handoffId))
  }

  /** Advance the calling member's read/ack cursor through an existing channel sequence number. */
  @Remote("ackMessages")
  async ackMessages(channelId: string, throughSeq: number): Promise<CursorDto> {
    return translate(() => this.service.ackMessages(this.member("channel.read"), channelId, throughSeq))
  }

  /** Read the calling member's own read/ack cursor without mutating it. */
  @Remote("getCursor")
  async getCursor(channelId: string): Promise<CursorDto> {
    return translate(() => this.service.getCursor(this.member("channel.read"), channelId))
  }

  /** Create a channel; the caller becomes its owner participant. */
  @Remote("create")
  async create(request: CreateChannelRequest): Promise<ChannelDto> {
    return translate(() => this.service.createChannel(this.member("channel.manage"), request))
  }

  /** Add an existing workspace member as channel worker/observer. */
  @Remote("addParticipant")
  async addParticipant(request: AddParticipantRequest): Promise<ParticipantDto> {
    return translate(() => this.service.addParticipant(this.member("channel.manage"), request.channelId, request.memberId, request.role))
  }

  /** Change a non-owner participant's channel role. */
  @Remote("setParticipantRole")
  async setParticipantRole(request: SetParticipantRoleRequest): Promise<ParticipantDto> {
    return translate(() => this.service.setParticipantRole(this.member("channel.manage"), request.channelId, request.memberId, request.role))
  }

  /** Remove a non-owner participant. */
  @Remote("removeParticipant")
  async removeParticipant(request: RemoveParticipantRequest): Promise<boolean> {
    return translate(() => this.service.removeParticipant(this.member("channel.manage"), request.channelId, request.memberId))
  }

  /** Pause new handoff creation/claiming without interrupting an in-flight lease. */
  @Remote("pause")
  async pause(channelId: string): Promise<ChannelDto> {
    return translate(() => this.service.pauseChannel(this.member("channel.manage"), channelId))
  }

  /** Resume new handoff creation/claiming. */
  @Remote("resume")
  async resume(channelId: string): Promise<ChannelDto> {
    return translate(() => this.service.resumeChannel(this.member("channel.manage"), channelId))
  }

  /** Archive a channel; history persists and further writes are refused. */
  @Remote("archive")
  async archive(channelId: string): Promise<ChannelDto> {
    return translate(() => this.service.archiveChannel(this.member("channel.manage"), channelId))
  }

  /** Append one ordinary message/reply. */
  @Remote("post")
  async post(request: PostMessageRequest): Promise<MessageDto> {
    return translate(() => this.service.postMessage(this.member("channel.post"), request))
  }

  /** Publish a request message together with its reliable handoff. */
  @Remote("request")
  async request(request: RequestHandoffRequest): Promise<SubmitHandoffResultDto> {
    return translate(() => this.service.requestHandoff(this.member("channel.post"), request))
  }

  /** Cancel a non-terminal handoff as its requester or channel owner. */
  @Remote("cancel")
  async cancel(request: HandoffControlRequest): Promise<HandoffDto> {
    return translate(() => this.service.cancel(this.member("channel.read"), request))
  }

  /** Retry a failed/dead handoff by creating a new request message and handoff. */
  @Remote("retry")
  async retry(request: RetryHandoffRequest): Promise<SubmitHandoffResultDto> {
    return translate(() => this.service.retry(this.member("channel.post"), request))
  }

  /** Reference an existing workspace work item from a handoff as its requester or channel owner. */
  @Remote("linkIssue")
  async linkIssue(request: LinkIssueRequest): Promise<HandoffDto> {
    return translate(() => this.service.linkIssue(this.member("issue.write"), request.handoffId, request.issueId))
  }

  /** Reference an existing workspace document from a handoff as its requester or channel owner. */
  @Remote("linkDocument")
  async linkDocument(request: LinkDocumentRequest): Promise<HandoffDto> {
    return translate(() => this.service.linkDocument(this.member("document.write"), request.handoffId, request.documentId))
  }

  /** Create a project work item from a request message and store only its id on the handoff; idempotent per requestId. */
  @Remote("promoteToIssue")
  async promoteToIssue(request: PromoteHandoffRequest): Promise<PromoteHandoffResultDto> {
    return translate(() => {
      const promoted = this.service.promoteToIssue(this.member("issue.write"), request)
      return { issue: issueDto(promoted.issue), handoff: promoted.handoff }
    })
  }

  /** Owner-only runtime policy patch; omitted fields stay unchanged and nullable optional fields clear. */
  @Remote("updatePolicy")
  async updatePolicy(request: UpdatePolicyRequest): Promise<ChannelDto> {
    return translate(() => this.service.updatePolicy(this.member("channel.manage"), request))
  }

  /** Read bounded recent runtime approvals newest-pending first. */
  @Remote("listApprovals")
  async listApprovals(channelId: string, options?: ListLimitOptionsDto): Promise<readonly ApprovalDto[]> {
    return translate(() => this.service.listApprovals(this.member("channel.read"), channelId, options ?? {}))
  }

  /** Owner-only allow-once/deny decision for a live runtime approval. */
  @Remote("decideApproval")
  async decideApproval(request: DecideApprovalRequest): Promise<ApprovalDto> {
    return translate(() => this.service.decideApproval(this.member("channel.manage"), request.channelId, request.approvalId, request.decision))
  }

  /** Register an owner-managed webhook; returns the one-time signing secret only in this result. */
  @Remote("registerWebhook")
  async registerWebhook(request: RegisterWebhookRequest): Promise<WebhookRegistrationDto> {
    return translate(() => this.service.registerWebhook(this.member("channel.manage"), request))
  }

  /** List subscriptions without signing material. */
  @Remote("listWebhooks")
  async listWebhooks(channelId: string): Promise<readonly WebhookDto[]> {
    return translate(() => this.service.listWebhooks(this.member("channel.read"), channelId))
  }

  /** Rotate an owner-managed webhook secret; returns the new one-time secret only in this result. */
  @Remote("rotateWebhookSecret")
  async rotateWebhookSecret(request: WebhookIdRequest): Promise<WebhookRegistrationDto> {
    return translate(() => this.service.rotateWebhookSecret(this.member("channel.manage"), request.channelId, request.webhookId))
  }

  /** Edit an existing owner-managed webhook URL/event filter while preserving its secret/ledger. */
  @Remote("updateWebhook")
  async updateWebhook(request: UpdateWebhookRequest): Promise<WebhookDto> {
    return translate(() => this.service.updateWebhook(this.member("channel.manage"), request))
  }

  /** Re-enable an auto-disabled subscription, resetting its consecutive-failure streak. */
  @Remote("setWebhookEnabled")
  async setWebhookEnabled(request: SetWebhookEnabledRequest): Promise<WebhookDto> {
    return translate(() => this.service.setWebhookEnabled(this.member("channel.manage"), request.channelId, request.webhookId, request.enabled))
  }

  /** Remove a subscription and its deliveries/alerts. */
  @Remote("removeWebhook")
  async removeWebhook(request: WebhookIdRequest): Promise<boolean> {
    return translate(() => this.service.removeWebhook(this.member("channel.manage"), request.channelId, request.webhookId))
  }

  /** Read bounded non-secret webhook delivery projections. */
  @Remote("listWebhookDeliveries")
  async listWebhookDeliveries(channelId: string): Promise<readonly WebhookDeliveryDto[]> {
    return translate(() => this.service.listWebhookDeliveries(this.member("channel.read"), channelId))
  }

  /** Read bounded non-secret operational alert history. */
  @Remote("listWebhookAlerts")
  async listWebhookAlerts(channelId: string, options?: ListLimitOptionsDto): Promise<readonly WebhookAlertDto[]> {
    return translate(() => this.service.listWebhookAlerts(this.member("channel.read"), channelId, options ?? {}))
  }

  /** Channel-owner read of durable webhook-dispatcher leader health; non-owner callers receive the same forbidden failure as other owner actions. */
  @Remote("dispatcherHealth")
  async dispatcherHealth(channelId: string): Promise<DispatcherHealthDto> {
    return translate(() => this.service.getDispatcherHealth(this.member("channel.manage"), channelId))
  }

  /** Owner acknowledgement of an alert; immutable and idempotent. */
  @Remote("acknowledgeWebhookAlert")
  async acknowledgeWebhookAlert(request: AlertIdRequest): Promise<WebhookAlertDto> {
    return translate(() => this.service.acknowledgeWebhookAlert(this.member("channel.manage"), request.channelId, request.alertId))
  }

  /** Requeue one terminal dead delivery under the same delivery id. */
  @Remote("replayWebhookDelivery")
  async replayWebhookDelivery(request: WebhookDeliveryRequest): Promise<WebhookDeliveryDto> {
    return translate(() => this.service.replayWebhookDelivery(this.member("channel.manage"), request.channelId, request.deliveryId))
  }

  private member(action: ChannelAction | ProjectAction): ChannelMember {
    let resolved: ChannelMember | undefined
    try {
      resolved = this.resolveCaller(this.ctx.invocation)
    } catch {
      resolved = undefined
    }
    if (resolved === undefined) {
      throw new RemoteError("channel/failure", "an authenticated Matter channel member is required", { domainCode: "channel/forbidden" })
    }
    if (action.startsWith("channel.") && !this.scopesAllow(action as ChannelAction)) {
      throw new RemoteError("channel/failure", `PAT scope does not include ${action}`, { domainCode: "channel/forbidden" })
    }
    return resolved
  }

  /** Whether the invocation's PAT scopes allow one channel action; sessions and unrestricted principals pass. */
  private scopesAllow(action: ChannelAction): boolean {
    const principal = this.ctx.invocation?.peer.principal as MatterMemberPrincipal | undefined
    if (principal?.kind !== "matter-member") return true
    const scopes = principal.scopes
    return scopes === undefined || scopes.length === 0 || scopes.includes(action)
  }
}

/** Project a work item to the concrete DTO wire shape without free-form storage fields. */
function issueDto(issue: IssueRecord): PromotedIssueDto {
  return {
    id: issue.id, workspaceId: issue.workspaceId, title: issue.title, status: issue.status, issueType: issue.issueType,
    areas: [...issue.areas], labels: [...issue.labels], sortKey: issue.sortKey, createdBy: issue.createdBy,
    rev: issue.rev, contentRev: issue.contentRev, createdAt: issue.createdAt, updatedAt: issue.updatedAt,
    ...(issue.projectId === undefined ? {} : { projectId: issue.projectId }),
    ...(issue.parentId === undefined ? {} : { parentId: issue.parentId }),
    ...(issue.kind === undefined ? {} : { kind: issue.kind }),
    ...(issue.priority === undefined ? {} : { priority: issue.priority }),
    ...(issue.milestone === undefined ? {} : { milestone: issue.milestone }),
    ...(issue.milestoneId === undefined ? {} : { milestoneId: issue.milestoneId }),
    ...(issue.startDate === undefined ? {} : { startDate: issue.startDate }),
    ...(issue.dueDate === undefined ? {} : { dueDate: issue.dueDate }),
    ...(issue.noDeliverableReason === undefined ? {} : { noDeliverableReason: issue.noDeliverableReason }),
    ...(issue.md === undefined ? {} : { md: issue.md }),
    ...(issue.deletedAt === undefined ? {} : { deletedAt: issue.deletedAt }),
  }
}

/** Run a synchronous domain operation and project ChannelError into the stable gateway failure. */
function translate<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof ChannelError) {
      throw new RemoteError("channel/failure", error.message, { domainCode: error.code })
    }
    throw error
  }
}
