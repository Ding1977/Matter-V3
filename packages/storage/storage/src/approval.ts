/** Durable human-in-the-loop runtime permission requests bound to one leased handoff attempt. */

export type ChannelApprovalStatus = "pending" | "approved" | "denied" | "expired" | "canceled"

export interface ChannelApprovalRecord {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly handoffId: string
  readonly leaseVersion: number
  /** Worker-supplied deterministic idempotency key for one ACP permission prompt. */
  readonly clientRequestId: string
  readonly toolCallId?: string
  readonly toolKind?: string
  readonly toolTitle?: string
  readonly status: ChannelApprovalStatus
  readonly createdAt: number
  readonly expiresAt: number
  readonly decidedAt?: number
  readonly decidedBy?: string
}

export interface ChannelApprovalStore {
  insert(record: ChannelApprovalRecord): void
  get(id: string): ChannelApprovalRecord | undefined
  getByClientRequest(handoffId: string, leaseVersion: number, clientRequestId: string): ChannelApprovalRecord | undefined
  replace(record: ChannelApprovalRecord): void
  listByChannel(workspaceId: string, channelId: string, limit: number): readonly ChannelApprovalRecord[]
}
