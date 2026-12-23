/**
 * Wire DTOs for the Agent Channels Remote gateway.
 *
 * These shapes deliberately mirror the domain read models without exposing
 * storage handles, SQLite rows, signing material or Worker-only lease RPCs.
 * `signingSecret` appears only once in registration/rotation responses.
 *
 * @module @matter/agent-channel-controller/dto
 */

export type ChannelParticipantRoleDto = "owner" | "worker" | "observer"
export type ChannelMessageKindDto = "message" | "request" | "reply" | "result"
export type ChannelHandoffStatusDto = "queued" | "leased" | "retry_wait" | "completed" | "failed" | "dead" | "canceled"
export type ChannelApprovalStatusDto = "pending" | "approved" | "denied" | "expired" | "canceled"
export type ChannelWebhookPurposeDto = "business" | "alerts"
export type ChannelWebhookDeliveryStatusDto = "pending" | "delivered" | "dead"

/** One named sliding-window request quota. */
export interface ChannelPolicyRequestWindowDto {
  readonly name: string
  readonly maxRequests: number
  readonly windowMs: number
}

/** Complete persisted channel policy accepted by create. */
export interface ChannelPolicyDto {
  readonly leaseMs?: number
  readonly maxAttempts?: number
  readonly retryBaseMs?: number
  readonly retryCapMs?: number
  readonly maxRequestsPerWindow?: number
  readonly requestWindowMs?: number
  readonly requestWindows?: readonly ChannelPolicyRequestWindowDto[]
  readonly maxRequestDepth?: number
  readonly maxTokensPerChain?: number
  readonly maxToolCallsPerChain?: number
  readonly maxCostMicrosPerChain?: number
  readonly webhookFailureThreshold?: number
  readonly webhookReplayCooldownMs?: number
  readonly webhookMaxReplays?: number
  readonly webhookProbeIntervalMs?: number
  readonly webhookProbeMaxIntervalMs?: number
  readonly webhookProbeJitterPercent?: number
}

/** Policy patch for runtime update; only optional fields may be cleared with null. */
export interface ChannelPolicyPatchDto {
  readonly leaseMs?: number
  readonly maxAttempts?: number
  readonly retryBaseMs?: number
  readonly retryCapMs?: number
  readonly maxRequestsPerWindow?: number | null
  readonly requestWindowMs?: number | null
  readonly requestWindows?: readonly ChannelPolicyRequestWindowDto[] | null
  readonly maxRequestDepth?: number | null
  readonly maxTokensPerChain?: number | null
  readonly maxToolCallsPerChain?: number | null
  readonly maxCostMicrosPerChain?: number | null
  readonly webhookFailureThreshold?: number
  readonly webhookReplayCooldownMs?: number
  readonly webhookMaxReplays?: number
  readonly webhookProbeIntervalMs?: number
  readonly webhookProbeMaxIntervalMs?: number
  readonly webhookProbeJitterPercent?: number
}

/** One channel worker participant with online presence (heartbeat TTL evaluated by the server). */
export interface ChannelWorkerDto {
  readonly memberId: string
  readonly name?: string
  readonly kind?: string
  readonly workerId?: string
  readonly runtime?: string
  readonly registered: boolean
  readonly online: boolean
  readonly lastHeartbeatAt?: number
}

export interface ChannelDto {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly purposeMd?: string
  readonly policyJson: string
  readonly createdBy: string
  readonly createdAt: number
  readonly pausedAt?: number
  readonly archivedAt?: number
}

export interface ParticipantDto {
  readonly channelId: string
  readonly memberId: string
  readonly role: ChannelParticipantRoleDto
  readonly joinedAt: number
}

export interface MessageDto {
  readonly id: string
  readonly channelId: string
  readonly seq: number
  readonly senderId: string
  readonly kind: ChannelMessageKindDto
  readonly bodyMd: string
  readonly replyToMessageId?: string
  readonly requestMessageId?: string
  readonly createdAt: number
}

export interface HandoffDto {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly requestMessageId: string
  readonly rootRequestMessageId?: string
  readonly chainDepth?: number
  readonly requesterId: string
  readonly assigneeId: string
  readonly status: ChannelHandoffStatusDto
  readonly attemptCount: number
  readonly maxAttempts: number
  readonly leaseVersion: number
  readonly leaseExpiresAt?: number
  readonly availableAt?: number
  readonly resultMessageId?: string
  readonly linkedIssueId?: string
  readonly linkedDocumentId?: string
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly terminalAt?: number
}

export interface UsageDto {
  readonly handoffId: string
  readonly workspaceId: string
  readonly channelId: string
  readonly attemptCount: number
  readonly rootRequestMessageId: string
  readonly tokenUnits?: number
  readonly toolCalls?: number
  readonly costMicros?: number
  readonly source: string
  readonly recordedAt: number
}

export interface CursorDto {
  readonly channelId: string
  readonly memberId: string
  readonly lastReadSeq: number
  readonly lastAckedSeq: number
  readonly updatedAt: number
}

export interface ApprovalDto {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly handoffId: string
  readonly leaseVersion: number
  readonly clientRequestId: string
  readonly toolCallId?: string
  readonly toolKind?: string
  readonly toolTitle?: string
  readonly status: ChannelApprovalStatusDto
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt?: number
  readonly decidedBy?: string
}

export interface WebhookDto {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly url: string
  readonly events: readonly string[]
  readonly purpose: ChannelWebhookPurposeDto
  readonly enabled: boolean
  readonly consecutiveFailures: number
  readonly probeFailures: number
  readonly nextProbeAt?: number
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface WebhookRegistrationDto {
  readonly webhook: WebhookDto
  /** Shown exactly once by registration/rotation; never returned by reads. */
  readonly signingSecret: string
}

export interface WebhookDeliveryDto {
  readonly id: string
  readonly subscriptionId: string
  readonly channelId: string
  readonly eventSeq: number
  readonly eventType: string
  readonly status: ChannelWebhookDeliveryStatusDto
  readonly attemptCount: number
  readonly nextAttemptAt: number
  readonly lastAttemptAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly deliveredAt?: number
  readonly replayCount: number
  readonly lastReplayedAt?: number
}

export interface WebhookAlertDto {
  readonly id: string
  readonly channelId: string
  readonly webhookId: string
  readonly kind: string
  readonly at: number
  readonly deliveryId?: string
  readonly eventType?: string
  readonly attemptCount?: number
  readonly probeAttempt?: number
  readonly probeFailures?: number
  readonly failedProbes?: number
  readonly consecutiveFailures?: number
  readonly threshold?: number
  readonly nominalDelayMs?: number
  readonly jitterMs?: number
  readonly delayMs?: number
  readonly capped?: boolean
  readonly nextProbeAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly reason?: string
  readonly acknowledgedAt?: number
  readonly acknowledgedBy?: string
}

/** Non-secret owner governance projection of the durable webhook-dispatcher leader lease. */
export interface DispatcherHealthDto {
  readonly state: "active" | "expired" | "released" | "unclaimed"
  readonly observedAt: number
  readonly remainingMs: number
  readonly leaderId?: string
  readonly fencingToken?: number
  readonly leaseExpiresAt?: number
  readonly acquiredAt?: number
  readonly renewedAt?: number
}

/** Composite authenticated read model for one channel. */
export interface ChannelDetailDto {
  readonly channel: ChannelDto
  readonly participants: readonly ParticipantDto[]
  readonly handoffs: readonly HandoffDto[]
  readonly usage: readonly UsageDto[]
  readonly approvals: readonly ApprovalDto[]
  readonly webhooks: readonly WebhookDto[]
  readonly webhookDeliveries: readonly WebhookDeliveryDto[]
  readonly webhookAlerts: readonly WebhookAlertDto[]
  /** Present only when the caller is this channel's owner with channel.manage. */
  readonly dispatcherHealth?: DispatcherHealthDto
  readonly workers?: readonly ChannelWorkerDto[]
}

export interface MessageReadOptionsDto {
  readonly since?: number
  readonly limit?: number
}

export interface MessagePageDto {
  readonly messages: readonly MessageDto[]
  readonly nextSeq: number
  readonly cursor: CursorDto
}

export interface ListLimitOptionsDto {
  readonly limit?: number
}

export interface CreateChannelRequest {
  readonly requestId: string
  readonly name: string
  readonly purposeMd?: string
  readonly policy?: ChannelPolicyDto
}

export interface AddParticipantRequest {
  readonly channelId: string
  readonly memberId: string
  readonly role: "worker" | "observer"
}

export interface SetParticipantRoleRequest {
  readonly channelId: string
  readonly memberId: string
  readonly role: "worker" | "observer"
}

export interface RemoveParticipantRequest {
  readonly channelId: string
  readonly memberId: string
}

export interface PostMessageRequest {
  readonly requestId: string
  readonly channelId: string
  readonly bodyMd: string
  readonly replyToMessageId?: string
}

export interface RequestHandoffRequest {
  readonly requestId: string
  readonly channelId: string
  readonly assigneeId: string
  readonly bodyMd: string
  readonly maxAttempts?: number
  readonly replyToMessageId?: string
}

export interface HandoffControlRequest {
  readonly requestId: string
  readonly handoffId: string
}

export interface RetryHandoffRequest {
  readonly requestId: string
  readonly handoffId: string
  readonly bodyMd?: string
}

export interface SubmitHandoffResultDto {
  readonly message: MessageDto
  readonly handoff: HandoffDto
}

export interface LinkIssueRequest {
  readonly handoffId: string
  readonly issueId: string
}

export interface LinkDocumentRequest {
  readonly handoffId: string
  readonly documentId: string
}

export interface PromoteHandoffRequest {
  readonly requestId: string
  readonly handoffId: string
  readonly title?: string
  readonly issueType?: "feature" | "bug" | "task"
  readonly priority?: "p0" | "p1" | "p2" | "p3" | "none"
}

/** Serializable work-item projection created by promoteToIssue; excludes free-form props/blocks. */
export interface PromotedIssueDto {
  readonly id: string
  readonly workspaceId: string
  readonly projectId?: string
  readonly parentId?: string
  readonly title: string
  readonly status: string
  readonly issueType: string
  readonly kind?: string
  readonly priority?: string
  readonly areas: readonly string[]
  readonly labels: readonly string[]
  readonly milestone?: string
  readonly milestoneId?: string
  readonly startDate?: string
  readonly dueDate?: string
  readonly sortKey: string
  readonly createdBy: string
  readonly noDeliverableReason?: string
  readonly rev: number
  readonly contentRev: number
  readonly md?: string
  readonly deletedAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PromoteHandoffResultDto {
  readonly issue: PromotedIssueDto
  readonly handoff: HandoffDto
}

export interface UpdatePolicyRequest {
  readonly channelId: string
  readonly policy: ChannelPolicyPatchDto
  readonly requestId?: string
}

export interface DecideApprovalRequest {
  readonly channelId: string
  readonly approvalId: string
  readonly decision: "approve" | "deny"
}

export interface RegisterWebhookRequest {
  readonly channelId: string
  readonly url: string
  readonly events?: readonly string[]
  readonly purpose?: ChannelWebhookPurposeDto
}

export interface WebhookIdRequest {
  readonly channelId: string
  readonly webhookId: string
}

export interface UpdateWebhookRequest extends WebhookIdRequest {
  readonly url?: string
  readonly events?: readonly string[]
}

export interface SetWebhookEnabledRequest extends WebhookIdRequest {
  readonly enabled: boolean
}

export interface WebhookDeliveryRequest {
  readonly channelId: string
  readonly deliveryId: string
}

export interface AlertIdRequest {
  readonly channelId: string
  readonly alertId: string
}
