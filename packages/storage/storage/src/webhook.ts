/** Durable per-channel webhook subscriptions and signed-delivery state. */

export type ChannelWebhookDeliveryStatus = "pending" | "delivered" | "dead"
/** Business subscriptions forward channel summaries; alert subscriptions only forward non-secret internal alert events. */
export type ChannelWebhookPurpose = "business" | "alerts"

/** Subscription stored by the Host. `secret` is never returned by list/read APIs. */
export interface ChannelWebhookRecord {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly url: string
  readonly events: readonly string[]
  /** Defaults to business for pre-V23 rows. */
  readonly purpose: ChannelWebhookPurpose
  readonly secret: string
  readonly enabled: boolean
  readonly startSeq: number
  readonly lastScannedSeq: number
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  /** Consecutive terminal dead deliveries since the latest delivered result or explicit enable. */
  readonly consecutiveFailures: number
  /** Failed automatic recovery probes since the subscription was auto-disabled. */
  readonly probeFailures: number
  /** Next domain time for an automatic recovery probe; absent when disabled for manual control or probes are not configured. */
  readonly nextProbeAt?: number
}

/** One at-least-once delivery attempt stream for a subscription/outbox pair. */
export interface ChannelWebhookDeliveryRecord {
  readonly id: string
  readonly workspaceId: string
  readonly subscriptionId: string
  readonly channelId: string
  readonly eventSeq: number
  readonly eventType: string
  readonly payloadJson: string
  readonly status: ChannelWebhookDeliveryStatus
  readonly attemptCount: number
  readonly nextAttemptAt: number
  readonly lastAttemptAt?: number
  readonly lastHttpStatus?: number
  readonly lastError?: string
  readonly deliveredAt?: number
  /** Number of owner-authorized manual dead-letter replays; dispatcher retries/redeliveries do not increment it. */
  readonly replayCount?: number
  /** Domain time of the latest manual replay, used to enforce the cooldown while the delivery is dead again. */
  readonly lastReplayedAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Database-backed leader lease for the signed webhook dispatcher. Exactly one row may exist. */
export interface ChannelWebhookDispatcherLease {
  readonly ownerId: string
  /** Monotonic fencing token incremented whenever leadership changes hands or an expired lease is reacquired. */
  readonly fencingToken: number
  readonly leaseExpiresAt: number
  readonly acquiredAt: number
  readonly renewedAt: number
}

/** Durable operational alert kinds emitted only by the signed webhook dispatcher. */
export type ChannelWebhookAlertKind = "auto_disabled" | "probe_failed" | "probe_recovered"

/** Append-only bounded webhook alert history. Payload is non-secret status metadata, never content or signing material. */
export interface ChannelWebhookAlertRecord {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly subscriptionId: string
  readonly kind: ChannelWebhookAlertKind
  readonly createdAt: number
  readonly payloadJson: string
  readonly acknowledgedAt?: number
  readonly acknowledgedBy?: string
}

export interface ChannelWebhookStore {
  insertSubscription(record: ChannelWebhookRecord): void
  getSubscription(id: string): ChannelWebhookRecord | undefined
  getDispatcherLease(): ChannelWebhookDispatcherLease | undefined
  putDispatcherLease(lease: ChannelWebhookDispatcherLease): void
  listSubscriptions(workspaceId: string, channelId: string): readonly ChannelWebhookRecord[]
  listEnabledSubscriptions(): readonly ChannelWebhookRecord[]
  setSubscriptionCursor(id: string, scannedSeq: number, updatedAt: number): void
  rotateSubscriptionSecret(id: string, secret: string, updatedAt: number): boolean
  setSubscriptionEnabled(id: string, enabled: boolean, updatedAt: number): boolean
  updateSubscriptionHealth(id: string, enabled: boolean, consecutiveFailures: number, updatedAt: number): boolean
  updateSubscriptionProbe(id: string, probeFailures: number, nextProbeAt: number | undefined, updatedAt: number): boolean
  listDueProbeSubscriptions(at: number, limit: number): readonly ChannelWebhookRecord[]
  updateSubscriptionConfig(id: string, url: string, events: readonly string[], updatedAt: number): boolean
  removeSubscription(workspaceId: string, channelId: string, id: string): boolean
  insertDelivery(record: ChannelWebhookDeliveryRecord): void
  getDelivery(id: string): ChannelWebhookDeliveryRecord | undefined
  listDeliveries(workspaceId: string, channelId: string): readonly ChannelWebhookDeliveryRecord[]
  listDueDeliveries(at: number, limit: number): readonly ChannelWebhookDeliveryRecord[]
  updateDelivery(record: ChannelWebhookDeliveryRecord): void
  removeDeliveriesForSubscription(subscriptionId: string): number
  insertAlert(record: ChannelWebhookAlertRecord): void
  getAlert(id: string): ChannelWebhookAlertRecord | undefined
  acknowledgeAlert(id: string, acknowledgedBy: string, acknowledgedAt: number): boolean
  listAlerts(workspaceId: string, channelId: string, limit: number): readonly ChannelWebhookAlertRecord[]
  pruneAlerts(workspaceId: string, channelId: string, keep: number): number
  removeAlertsForSubscription(subscriptionId: string): number
}
