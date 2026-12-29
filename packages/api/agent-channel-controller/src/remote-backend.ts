/**
 * HTTP adapter for the Agent Channel backend port.
 *
 * Every method forwards to the standalone service's `/api/matterChannels/*`
 * endpoint with the same named parameters the endpoint declares; the caller is
 * re-derived there from the personal token, so it is not sent.
 *
 * @module @matter/agent-channel-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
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

/** Remote implementation of {@link ChannelBackend} over HTTP. */
export class AgentChannelRemoteBackend implements ChannelBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterChannels/${method}`, args)
  }

  list(_caller: ChannelControllerCaller): Promise<readonly ChannelDto[]> {
    return this.call("list", {})
  }

  get(_caller: ChannelControllerCaller, channelId: string): Promise<ChannelDetailDto> {
    return this.call("get", { channelId })
  }

  readMessages(_caller: ChannelControllerCaller, channelId: string, options: MessageReadOptionsDto = {}): Promise<MessagePageDto> {
    return this.call("readMessages", { channelId, options })
  }

  getHandoff(_caller: ChannelControllerCaller, handoffId: string): Promise<HandoffDto> {
    return this.call("getHandoff", { handoffId })
  }

  ackMessages(_caller: ChannelControllerCaller, channelId: string, throughSeq: number): Promise<CursorDto> {
    return this.call("ackMessages", { channelId, throughSeq })
  }

  getCursor(_caller: ChannelControllerCaller, channelId: string): Promise<CursorDto> {
    return this.call("getCursor", { channelId })
  }

  create(_caller: ChannelControllerCaller, request: CreateChannelRequest): Promise<ChannelDto> {
    return this.call("create", { request })
  }

  addParticipant(_caller: ChannelControllerCaller, request: AddParticipantRequest): Promise<ParticipantDto> {
    return this.call("addParticipant", { request })
  }

  setParticipantRole(_caller: ChannelControllerCaller, request: SetParticipantRoleRequest): Promise<ParticipantDto> {
    return this.call("setParticipantRole", { request })
  }

  removeParticipant(_caller: ChannelControllerCaller, request: RemoveParticipantRequest): Promise<boolean> {
    return this.call("removeParticipant", { request })
  }

  pause(_caller: ChannelControllerCaller, channelId: string): Promise<ChannelDto> {
    return this.call("pause", { channelId })
  }

  resume(_caller: ChannelControllerCaller, channelId: string): Promise<ChannelDto> {
    return this.call("resume", { channelId })
  }

  archive(_caller: ChannelControllerCaller, channelId: string): Promise<ChannelDto> {
    return this.call("archive", { channelId })
  }

  post(_caller: ChannelControllerCaller, request: PostMessageRequest): Promise<MessageDto> {
    return this.call("post", { request })
  }

  request(_caller: ChannelControllerCaller, request: RequestHandoffRequest): Promise<SubmitHandoffResultDto> {
    return this.call("request", { request })
  }

  cancel(_caller: ChannelControllerCaller, request: HandoffControlRequest): Promise<HandoffDto> {
    return this.call("cancel", { request })
  }

  retry(_caller: ChannelControllerCaller, request: RetryHandoffRequest): Promise<SubmitHandoffResultDto> {
    return this.call("retry", { request })
  }

  linkIssue(_caller: ChannelControllerCaller, request: LinkIssueRequest): Promise<HandoffDto> {
    return this.call("linkIssue", { request })
  }

  linkDocument(_caller: ChannelControllerCaller, request: LinkDocumentRequest): Promise<HandoffDto> {
    return this.call("linkDocument", { request })
  }

  promoteToIssue(_caller: ChannelControllerCaller, request: PromoteHandoffRequest): Promise<PromoteHandoffResultDto> {
    return this.call("promoteToIssue", { request })
  }

  updatePolicy(_caller: ChannelControllerCaller, request: UpdatePolicyRequest): Promise<ChannelDto> {
    return this.call("updatePolicy", { request })
  }

  listApprovals(_caller: ChannelControllerCaller, channelId: string, options: ListLimitOptionsDto = {}): Promise<readonly ApprovalDto[]> {
    return this.call("listApprovals", { channelId, options })
  }

  decideApproval(_caller: ChannelControllerCaller, request: DecideApprovalRequest): Promise<ApprovalDto> {
    return this.call("decideApproval", { request })
  }

  registerWebhook(_caller: ChannelControllerCaller, request: RegisterWebhookRequest): Promise<WebhookRegistrationDto> {
    return this.call("registerWebhook", { request })
  }

  listWebhooks(_caller: ChannelControllerCaller, channelId: string): Promise<readonly WebhookDto[]> {
    return this.call("listWebhooks", { channelId })
  }

  rotateWebhookSecret(_caller: ChannelControllerCaller, request: WebhookIdRequest): Promise<WebhookRegistrationDto> {
    return this.call("rotateWebhookSecret", { request })
  }

  updateWebhook(_caller: ChannelControllerCaller, request: UpdateWebhookRequest): Promise<WebhookDto> {
    return this.call("updateWebhook", { request })
  }

  setWebhookEnabled(_caller: ChannelControllerCaller, request: SetWebhookEnabledRequest): Promise<WebhookDto> {
    return this.call("setWebhookEnabled", { request })
  }

  removeWebhook(_caller: ChannelControllerCaller, request: WebhookIdRequest): Promise<boolean> {
    return this.call("removeWebhook", { request })
  }

  listWebhookDeliveries(_caller: ChannelControllerCaller, channelId: string): Promise<readonly WebhookDeliveryDto[]> {
    return this.call("listWebhookDeliveries", { channelId })
  }

  listWebhookAlerts(_caller: ChannelControllerCaller, channelId: string, options: ListLimitOptionsDto = {}): Promise<readonly WebhookAlertDto[]> {
    return this.call("listWebhookAlerts", { channelId, options })
  }

  dispatcherHealth(_caller: ChannelControllerCaller, channelId: string): Promise<DispatcherHealthDto> {
    return this.call("dispatcherHealth", { channelId })
  }

  acknowledgeWebhookAlert(_caller: ChannelControllerCaller, request: AlertIdRequest): Promise<WebhookAlertDto> {
    return this.call("acknowledgeWebhookAlert", { request })
  }

  replayWebhookDelivery(_caller: ChannelControllerCaller, request: WebhookDeliveryRequest): Promise<WebhookDeliveryDto> {
    return this.call("replayWebhookDelivery", { request })
  }
}
