/**
 * Transport-neutral orchestration for the `matterChannels` surface.
 *
 * Shared by the DSH Remote adapter, the standalone Matter HTTP service and the
 * local host: every method first applies `decideRequest` with the caller's
 * workspace role and non-empty PAT scopes, then delegates to the synchronous
 * channel domain (which enforces participation, channel-owner and lease rules).
 *
 * @module @matter/agent-channel-controller/service
 */

import { decideRequest } from "@matter/authorize"
import type { AsyncBackend } from "@matter/matter-http-client"
import { ChannelError, createAgentChannelService, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import type { IssueRecord, MatterDb } from "@matter/storage"
import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import type {
  AddParticipantRequest,
  AlertIdRequest,
  ApprovalDto,
  ChannelDetailDto,
  ChannelDto,
  ChannelWorkerDto,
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

/** Authenticated caller facts for one channel operation. */
export interface ChannelControllerCaller {
  readonly memberId: string
  readonly role: MemberRole
  /** Non-empty personal token scopes; absent means the full role. */
  readonly scopes?: readonly string[]
}

/** Options for one controller instance. */
export interface ChannelControllerOptions {
  readonly workspaceId?: string
  readonly now?: () => number
  /** Deployment allowlist of non-public webhook receiver hostnames; public hosts stay allowed by default. */
  readonly webhookAllowedHosts?: readonly string[]
}

/** Backend port every transport implements; `listWorkers` stays on the read model and has no endpoint. */
export type ChannelBackend = AsyncBackend<Omit<AgentChannelControllerService, "listWorkers">>

/** Transport-neutral channel administration and member operations. */
export class AgentChannelControllerService {
  private readonly channels: AgentChannelService

  /**
   * @param db - database handle.
   * @param options - workspace and clock.
   */
  constructor(db: MatterDb, options: ChannelControllerOptions = {}) {
    this.channels = createAgentChannelService(db, {
      workspaceId: options.workspaceId ?? "default",
      validateMembers: true,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }),
    })
  }

  private member(caller: ChannelControllerCaller, action: AuthorizationAction): ChannelMember {
    const decision = decideRequest({
      role: caller.role,
      action,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
    })
    if (!decision.allowed) {
      throw new ChannelError("channel/forbidden", decision.reason === "scope"
        ? `token scope does not grant ${action}`
        : `role ${caller.role} may not ${action}`)
    }
    return { memberId: caller.memberId, role: caller.role }
  }

  list(caller: ChannelControllerCaller): readonly ChannelDto[] {
    return this.channels.listChannels(this.member(caller, "channel.read"))
  }

  get(caller: ChannelControllerCaller, channelId: string): ChannelDetailDto {
    const actor = this.member(caller, "channel.read")
    const visible = this.channels.getChannel(actor, channelId)
    let dispatcherHealth: DispatcherHealthDto | undefined
    if (caller.scopes === undefined || caller.scopes.length === 0 || caller.scopes.includes("channel.manage")) {
      try {
        dispatcherHealth = this.channels.getDispatcherHealth(actor, channelId)
      } catch (error) {
        if (!(error instanceof ChannelError) || error.code !== "channel/forbidden") throw error
      }
    }
    return {
      channel: visible.channel,
      participants: visible.participants,
      handoffs: this.channels.listHandoffs(actor, channelId),
      usage: this.channels.listUsage(actor, channelId),
      approvals: this.channels.listApprovals(actor, channelId),
      webhooks: this.channels.listWebhooks(actor, channelId),
      webhookDeliveries: this.channels.listWebhookDeliveries(actor, channelId),
      webhookAlerts: this.channels.listWebhookAlerts(actor, channelId),
      workers: this.channels.listWorkers(actor, channelId),
      ...(dispatcherHealth === undefined ? {} : { dispatcherHealth }),
    }
  }

  listWorkers(caller: ChannelControllerCaller, channelId: string): readonly ChannelWorkerDto[] {
    return this.channels.listWorkers(this.member(caller, "channel.read"), channelId)
  }

  readMessages(caller: ChannelControllerCaller, channelId: string, options: MessageReadOptionsDto = {}): MessagePageDto {
    return this.channels.readMessages(this.member(caller, "channel.read"), channelId, options)
  }

  getHandoff(caller: ChannelControllerCaller, handoffId: string): HandoffDto {
    return this.channels.getHandoff(this.member(caller, "channel.read"), handoffId)
  }

  ackMessages(caller: ChannelControllerCaller, channelId: string, throughSeq: number): CursorDto {
    return this.channels.ackMessages(this.member(caller, "channel.read"), channelId, throughSeq)
  }

  getCursor(caller: ChannelControllerCaller, channelId: string): CursorDto {
    return this.channels.getCursor(this.member(caller, "channel.read"), channelId)
  }

  create(caller: ChannelControllerCaller, request: CreateChannelRequest): ChannelDto {
    return this.channels.createChannel(this.member(caller, "channel.manage"), request)
  }

  addParticipant(caller: ChannelControllerCaller, request: AddParticipantRequest): ParticipantDto {
    return this.channels.addParticipant(this.member(caller, "channel.manage"), request.channelId, request.memberId, request.role)
  }

  setParticipantRole(caller: ChannelControllerCaller, request: SetParticipantRoleRequest): ParticipantDto {
    return this.channels.setParticipantRole(this.member(caller, "channel.manage"), request.channelId, request.memberId, request.role)
  }

  removeParticipant(caller: ChannelControllerCaller, request: RemoveParticipantRequest): boolean {
    return this.channels.removeParticipant(this.member(caller, "channel.manage"), request.channelId, request.memberId)
  }

  pause(caller: ChannelControllerCaller, channelId: string): ChannelDto {
    return this.channels.pauseChannel(this.member(caller, "channel.manage"), channelId)
  }

  resume(caller: ChannelControllerCaller, channelId: string): ChannelDto {
    return this.channels.resumeChannel(this.member(caller, "channel.manage"), channelId)
  }

  archive(caller: ChannelControllerCaller, channelId: string): ChannelDto {
    return this.channels.archiveChannel(this.member(caller, "channel.manage"), channelId)
  }

  post(caller: ChannelControllerCaller, request: PostMessageRequest): MessageDto {
    return this.channels.postMessage(this.member(caller, "channel.post"), request)
  }

  request(caller: ChannelControllerCaller, request: RequestHandoffRequest): SubmitHandoffResultDto {
    return this.channels.requestHandoff(this.member(caller, "channel.post"), request)
  }

  cancel(caller: ChannelControllerCaller, request: HandoffControlRequest): HandoffDto {
    return this.channels.cancel(this.member(caller, "channel.read"), request)
  }

  retry(caller: ChannelControllerCaller, request: RetryHandoffRequest): SubmitHandoffResultDto {
    return this.channels.retry(this.member(caller, "channel.post"), request)
  }

  linkIssue(caller: ChannelControllerCaller, request: LinkIssueRequest): HandoffDto {
    return this.channels.linkIssue(this.member(caller, "issue.write"), request.handoffId, request.issueId)
  }

  linkDocument(caller: ChannelControllerCaller, request: LinkDocumentRequest): HandoffDto {
    return this.channels.linkDocument(this.member(caller, "document.write"), request.handoffId, request.documentId)
  }

  promoteToIssue(caller: ChannelControllerCaller, request: PromoteHandoffRequest): PromoteHandoffResultDto {
    const promoted = this.channels.promoteToIssue(this.member(caller, "issue.write"), request)
    return { issue: issueDto(promoted.issue), handoff: promoted.handoff }
  }

  updatePolicy(caller: ChannelControllerCaller, request: UpdatePolicyRequest): ChannelDto {
    return this.channels.updatePolicy(this.member(caller, "channel.manage"), request)
  }

  listApprovals(caller: ChannelControllerCaller, channelId: string, options: ListLimitOptionsDto = {}): readonly ApprovalDto[] {
    return this.channels.listApprovals(this.member(caller, "channel.read"), channelId, options)
  }

  decideApproval(caller: ChannelControllerCaller, request: DecideApprovalRequest): ApprovalDto {
    return this.channels.decideApproval(this.member(caller, "channel.manage"), request.channelId, request.approvalId, request.decision)
  }

  registerWebhook(caller: ChannelControllerCaller, request: RegisterWebhookRequest): WebhookRegistrationDto {
    return this.channels.registerWebhook(this.member(caller, "channel.manage"), request)
  }

  listWebhooks(caller: ChannelControllerCaller, channelId: string): readonly WebhookDto[] {
    return this.channels.listWebhooks(this.member(caller, "channel.read"), channelId)
  }

  rotateWebhookSecret(caller: ChannelControllerCaller, request: WebhookIdRequest): WebhookRegistrationDto {
    return this.channels.rotateWebhookSecret(this.member(caller, "channel.manage"), request.channelId, request.webhookId)
  }

  updateWebhook(caller: ChannelControllerCaller, request: UpdateWebhookRequest): WebhookDto {
    return this.channels.updateWebhook(this.member(caller, "channel.manage"), request)
  }

  setWebhookEnabled(caller: ChannelControllerCaller, request: SetWebhookEnabledRequest): WebhookDto {
    return this.channels.setWebhookEnabled(this.member(caller, "channel.manage"), request.channelId, request.webhookId, request.enabled)
  }

  removeWebhook(caller: ChannelControllerCaller, request: WebhookIdRequest): boolean {
    return this.channels.removeWebhook(this.member(caller, "channel.manage"), request.channelId, request.webhookId)
  }

  listWebhookDeliveries(caller: ChannelControllerCaller, channelId: string): readonly WebhookDeliveryDto[] {
    return this.channels.listWebhookDeliveries(this.member(caller, "channel.read"), channelId)
  }

  listWebhookAlerts(caller: ChannelControllerCaller, channelId: string, options: ListLimitOptionsDto = {}): readonly WebhookAlertDto[] {
    return this.channels.listWebhookAlerts(this.member(caller, "channel.read"), channelId, options)
  }

  dispatcherHealth(caller: ChannelControllerCaller, channelId: string): DispatcherHealthDto {
    return this.channels.getDispatcherHealth(this.member(caller, "channel.manage"), channelId)
  }

  acknowledgeWebhookAlert(caller: ChannelControllerCaller, request: AlertIdRequest): WebhookAlertDto {
    return this.channels.acknowledgeWebhookAlert(this.member(caller, "channel.manage"), request.channelId, request.alertId)
  }

  replayWebhookDelivery(caller: ChannelControllerCaller, request: WebhookDeliveryRequest): WebhookDeliveryDto {
    return this.channels.replayWebhookDelivery(this.member(caller, "channel.manage"), request.channelId, request.deliveryId)
  }
}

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
