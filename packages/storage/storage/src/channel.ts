/** Agent Channel storage contracts: channels, messages and execution handoffs. */

/** Channel-local role of a workspace member. */
export type ChannelParticipantRole = "owner" | "worker" | "observer"

/** Delivery-neutral kind of a channel message. */
export type ChannelMessageKind = "message" | "request" | "reply" | "result"

/** Delivery lifecycle of an execution request; not a project task status. */
export type ChannelHandoffStatus = "queued" | "leased" | "retry_wait" | "completed" | "failed" | "dead" | "canceled"

export interface AgentChannelRecord {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly purposeMd?: string
  readonly policyJson: string
  readonly createdBy: string
  readonly createdAt: number
  /** Set while an owner has paused handoff creation and claiming; archived remains terminal. */
  readonly pausedAt?: number
  readonly archivedAt?: number
}

export interface ChannelParticipantRecord {
  readonly channelId: string
  readonly memberId: string
  readonly role: ChannelParticipantRole
  readonly joinedAt: number
}

export interface ChannelMessageRecord {
  readonly id: string
  readonly channelId: string
  readonly seq: number
  readonly senderId: string
  readonly kind: ChannelMessageKind
  readonly bodyMd: string
  readonly replyToMessageId?: string
  readonly requestMessageId?: string
  readonly createdAt: number
}

export interface ChannelHandoffRecord {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly requestMessageId: string
  readonly requesterId: string
  readonly assigneeId: string
  readonly status: ChannelHandoffStatus
  readonly attemptCount: number
  readonly maxAttempts: number
  readonly leaseVersion: number
  readonly leaseExpiresAt?: number
  readonly availableAt?: number
  readonly resultMessageId?: string
  /** Optional explicit project-work references; never copied task truth or sync state. */
  readonly linkedIssueId?: string
  readonly linkedDocumentId?: string
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly terminalAt?: number
}

export interface ChannelCursorRecord {
  readonly channelId: string
  readonly memberId: string
  readonly lastReadSeq: number
  readonly lastAckedSeq: number
  readonly updatedAt: number
}

export interface ChannelStore {
  insert(record: AgentChannelRecord): void
  get(id: string): AgentChannelRecord | undefined
  list(workspaceId: string): readonly AgentChannelRecord[]
  listForMember(workspaceId: string, memberId: string): readonly AgentChannelRecord[]
  setPaused(id: string, at: number | undefined): void
  setArchived(id: string, at: number): void
}

export interface ChannelParticipantStore {
  add(record: ChannelParticipantRecord): void
  get(channelId: string, memberId: string): ChannelParticipantRecord | undefined
  list(channelId: string): readonly ChannelParticipantRecord[]
  remove(channelId: string, memberId: string): boolean
  setRole(channelId: string, memberId: string, role: ChannelParticipantRole): void
}

export interface ChannelMessageStore {
  insert(record: ChannelMessageRecord): void
  get(id: string): ChannelMessageRecord | undefined
  maxSeq(channelId: string): number
  list(channelId: string, sinceSeq: number, limit: number): readonly ChannelMessageRecord[]
}

export interface ChannelHandoffStore {
  insert(record: ChannelHandoffRecord): void
  replace(record: ChannelHandoffRecord): void
  get(id: string): ChannelHandoffRecord | undefined
  getByRequestMessage(requestMessageId: string): ChannelHandoffRecord | undefined
  listByChannel(channelId: string): readonly ChannelHandoffRecord[]
  listByAssignee(assigneeId: string, statuses: readonly ChannelHandoffStatus[]): readonly ChannelHandoffRecord[]
  listByStatus(status: ChannelHandoffStatus): readonly ChannelHandoffRecord[]
  listActive(channelId: string): readonly ChannelHandoffRecord[]
}

export interface ChannelCursorStore {
  get(channelId: string, memberId: string): ChannelCursorRecord | undefined
  put(record: ChannelCursorRecord): void
}
