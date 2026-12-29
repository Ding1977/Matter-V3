/**
 * Matter Remote gateway surface for Agent Channels.
 *
 * Every call resolves the current invocation principal and delegates to the
 * channel backend port, which applies `decideRequest` with the caller's role
 * and non-empty PAT scopes before reaching the channel domain (participation,
 * channel-owner rules and lease/idempotency fencing). This controller exposes
 * human/member operations only; Worker lease settlement RPCs stay on the
 * restricted Bearer `channel.work` transport.
 *
 * @module @matter/agent-channel-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { ChannelError } from "@matter/agent-channel"
import { MatterRemoteError } from "@matter/matter-http-client"
import type {
  AddParticipantRequest,
  AlertIdRequest,
  ApprovalDto,
  ChannelDetailDto,
  ChannelDto,
  CreateChannelRequest,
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
import type { ChannelBackend, ChannelControllerCaller } from "./service.ts"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** A channel-domain refusal; `domainCode` is the stable ChannelError code (for example `channel/lease-invalid`). */
    "channel/failure": { readonly domainCode: string }
  }
}

/** Resolves the Matter member behind one gateway invocation; undefined means unauthenticated/unknown. */
export type AgentChannelCallerResolver = (invocation: Context["invocation"]) => ChannelControllerCaller | undefined

/** Remote namespace `matterChannels` backed by one channel backend port. */
export class AgentChannelRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param backend - local controller service or HTTP adapter for the configured workspace.
   * @param resolveCaller - gateway principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly backend: ChannelBackend,
    private readonly resolveCaller: AgentChannelCallerResolver,
  ) {
    super(ctx, "matterChannels")
  }

  /** List channels the caller participates in. */
  @Remote("list")
  async list(): Promise<readonly ChannelDto[]> {
    return translate(() => this.backend.list(this.caller()))
  }

  /** Open one participating channel with its bounded read models. */
  @Remote("get")
  async get(channelId: string): Promise<ChannelDetailDto> {
    return translate(() => this.backend.get(this.caller(), channelId))
  }

  /** Read up to 100 messages from a cursor; this advances only the calling member's read cursor. */
  @Remote("readMessages")
  async readMessages(channelId: string, options?: MessageReadOptionsDto): Promise<MessagePageDto> {
    return translate(() => this.backend.readMessages(this.caller(), channelId, options ?? {}))
  }

  /** Read one handoff visible to a channel participant. */
  @Remote("getHandoff")
  async getHandoff(handoffId: string): Promise<HandoffDto> {
    return translate(() => this.backend.getHandoff(this.caller(), handoffId))
  }

  /** Advance the calling member's read/ack cursor through an existing channel sequence number. */
  @Remote("ackMessages")
  async ackMessages(channelId: string, throughSeq: number): Promise<CursorDto> {
    return translate(() => this.backend.ackMessages(this.caller(), channelId, throughSeq))
  }

  /** Read the calling member's own read/ack cursor without mutating it. */
  @Remote("getCursor")
  async getCursor(channelId: string): Promise<CursorDto> {
    return translate(() => this.backend.getCursor(this.caller(), channelId))
  }

  /** Create a channel; the caller becomes its owner participant. */
  @Remote("create")
  async create(request: CreateChannelRequest): Promise<ChannelDto> {
    return translate(() => this.backend.create(this.caller(), request))
  }

  /** Add an existing workspace member as channel worker/observer. */
  @Remote("addParticipant")
  async addParticipant(request: AddParticipantRequest): Promise<ParticipantDto> {
    return translate(() => this.backend.addParticipant(this.caller(), request))
  }

  /** Change a non-owner participant's channel role. */
  @Remote("setParticipantRole")
  async setParticipantRole(request: SetParticipantRoleRequest): Promise<ParticipantDto> {
    return translate(() => this.backend.setParticipantRole(this.caller(), request))
  }

  /** Remove a non-owner participant. */
  @Remote("removeParticipant")
  async removeParticipant(request: RemoveParticipantRequest): Promise<boolean> {
    return translate(() => this.backend.removeParticipant(this.caller(), request))
  }

  /** Pause new handoff creation/claiming without interrupting an in-flight lease. */
  @Remote("pause")
  async pause(channelId: string): Promise<ChannelDto> {
    return translate(() => this.backend.pause(this.caller(), channelId))
  }

  /** Resume new handoff creation/claiming. */
  @Remote("resume")
  async resume(channelId: string): Promise<ChannelDto> {
    return translate(() => this.backend.resume(this.caller(), channelId))
  }

  /** Archive a channel; history persists and further writes are refused. */
  @Remote("archive")
  async archive(channelId: string): Promise<ChannelDto> {
    return translate(() => this.backend.archive(this.caller(), channelId))
  }

  /** Append one ordinary message/reply. */
  @Remote("post")
  async post(request: PostMessageRequest): Promise<MessageDto> {
    return translate(() => this.backend.post(this.caller(), request))
  }

  /** Publish a request message together with its reliable handoff. */
  @Remote("request")
  async request(request: RequestHandoffRequest): Promise<SubmitHandoffResultDto> {
    return translate(() => this.backend.request(this.caller(), request))
  }

  /** Cancel a non-terminal handoff as its requester or channel owner. */
  @Remote("cancel")
  async cancel(request: HandoffControlRequest): Promise<HandoffDto> {
    return translate(() => this.backend.cancel(this.caller(), request))
  }

  /** Retry a failed/dead handoff by creating a new request message and handoff. */
  @Remote("retry")
  async retry(request: RetryHandoffRequest): Promise<SubmitHandoffResultDto> {
    return translate(() => this.backend.retry(this.caller(), request))
  }

  /** Reference an existing workspace work item from a handoff as its requester or channel owner. */
  @Remote("linkIssue")
  async linkIssue(request: LinkIssueRequest): Promise<HandoffDto> {
    return translate(() => this.backend.linkIssue(this.caller(), request))
  }

  /** Reference an existing workspace document from a handoff as its requester or channel owner. */
  @Remote("linkDocument")
  async linkDocument(request: LinkDocumentRequest): Promise<HandoffDto> {
    return translate(() => this.backend.linkDocument(this.caller(), request))
  }

  /** Create a project work item from a request message and store only its id on the handoff; idempotent per requestId. */
  @Remote("promoteToIssue")
  async promoteToIssue(request: PromoteHandoffRequest): Promise<PromoteHandoffResultDto> {
    return translate(() => this.backend.promoteToIssue(this.caller(), request))
  }

  /** Owner-only runtime policy patch; omitted fields stay unchanged and nullable optional fields clear. */
  @Remote("updatePolicy")
  async updatePolicy(request: UpdatePolicyRequest): Promise<ChannelDto> {
    return translate(() => this.backend.updatePolicy(this.caller(), request))
  }

  /** Read bounded recent runtime approvals newest-pending first. */
  @Remote("listApprovals")
  async listApprovals(channelId: string, options?: ListLimitOptionsDto): Promise<readonly ApprovalDto[]> {
    return translate(() => this.backend.listApprovals(this.caller(), channelId, options ?? {}))
  }

  /** Owner-only allow-once/deny decision for a live runtime approval. */
  @Remote("decideApproval")
  async decideApproval(request: DecideApprovalRequest): Promise<ApprovalDto> {
    return translate(() => this.backend.decideApproval(this.caller(), request))
  }

  /** Register an owner-managed webhook; returns the one-time signing secret only in this result. */
  @Remote("registerWebhook")
  async registerWebhook(request: RegisterWebhookRequest): Promise<WebhookRegistrationDto> {
    return translate(() => this.backend.registerWebhook(this.caller(), request))
  }

  /** List subscriptions without signing material. */
  @Remote("listWebhooks")
  async listWebhooks(channelId: string): Promise<readonly WebhookDto[]> {
    return translate(() => this.backend.listWebhooks(this.caller(), channelId))
  }

  /** Rotate an owner-managed webhook secret; returns the new one-time secret only in this result. */
  @Remote("rotateWebhookSecret")
  async rotateWebhookSecret(request: WebhookIdRequest): Promise<WebhookRegistrationDto> {
    return translate(() => this.backend.rotateWebhookSecret(this.caller(), request))
  }

  /** Edit an existing owner-managed webhook URL/event filter while preserving its secret/ledger. */
  @Remote("updateWebhook")
  async updateWebhook(request: UpdateWebhookRequest): Promise<WebhookDto> {
    return translate(() => this.backend.updateWebhook(this.caller(), request))
  }

  /** Re-enable an auto-disabled subscription, resetting its consecutive-failure streak. */
  @Remote("setWebhookEnabled")
  async setWebhookEnabled(request: SetWebhookEnabledRequest): Promise<WebhookDto> {
    return translate(() => this.backend.setWebhookEnabled(this.caller(), request))
  }

  /** Remove a subscription and its deliveries/alerts. */
  @Remote("removeWebhook")
  async removeWebhook(request: WebhookIdRequest): Promise<boolean> {
    return translate(() => this.backend.removeWebhook(this.caller(), request))
  }

  /** Read bounded non-secret webhook delivery projections. */
  @Remote("listWebhookDeliveries")
  async listWebhookDeliveries(channelId: string): Promise<readonly WebhookDeliveryDto[]> {
    return translate(() => this.backend.listWebhookDeliveries(this.caller(), channelId))
  }

  /** Read bounded non-secret operational alert history. */
  @Remote("listWebhookAlerts")
  async listWebhookAlerts(channelId: string, options?: ListLimitOptionsDto): Promise<readonly WebhookAlertDto[]> {
    return translate(() => this.backend.listWebhookAlerts(this.caller(), channelId, options ?? {}))
  }

  /** Channel-owner read of durable webhook-dispatcher leader health; non-owner callers receive the same forbidden failure as other owner actions. */
  @Remote("dispatcherHealth")
  async dispatcherHealth(channelId: string): Promise<DispatcherHealthDto> {
    return translate(() => this.backend.dispatcherHealth(this.caller(), channelId))
  }

  /** Owner acknowledgement of an alert; immutable and idempotent. */
  @Remote("acknowledgeWebhookAlert")
  async acknowledgeWebhookAlert(request: AlertIdRequest): Promise<WebhookAlertDto> {
    return translate(() => this.backend.acknowledgeWebhookAlert(this.caller(), request))
  }

  /** Requeue one terminal dead delivery under the same delivery id. */
  @Remote("replayWebhookDelivery")
  async replayWebhookDelivery(request: WebhookDeliveryRequest): Promise<WebhookDeliveryDto> {
    return translate(() => this.backend.replayWebhookDelivery(this.caller(), request))
  }

  private caller(): ChannelControllerCaller {
    let resolved: ChannelControllerCaller | undefined
    try {
      resolved = this.resolveCaller(this.ctx.invocation)
    } catch {
      resolved = undefined
    }
    if (resolved === undefined) {
      throw new RemoteError("channel/failure", "an authenticated Matter channel member is required", { domainCode: "channel/forbidden" })
    }
    return resolved
  }
}

/**
 * Run one backend operation and project channel failures into the stable gateway failure.
 * @param run - backend call.
 * @returns the backend result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw remoteErrorOf(error)
  }
}

/**
 * Map a channel failure onto the `channel/failure` Remote code, keeping the domain code.
 * @param error - thrown value.
 * @returns the Remote failure, or the original error when it is not a channel failure.
 */
function remoteErrorOf(error: unknown): unknown {
  if (error instanceof MatterRemoteError) {
    const details = error.details as { readonly domainCode?: string } | undefined
    return new RemoteError("channel/failure", error.message, { domainCode: details?.domainCode ?? error.code })
  }
  if (error instanceof ChannelError) {
    return new RemoteError("channel/failure", error.message, { domainCode: error.code })
  }
  return error
}
