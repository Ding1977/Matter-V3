/** Signed, retrying webhook delivery driven by the Matter Host from the durable outbox. */

import { createHmac, randomUUID } from "node:crypto"
import type { ChannelWebhookAlertKind, ChannelWebhookDeliveryRecord, ChannelWebhookDispatcherLease, ChannelWebhookRecord, MatterDb, MatterTransaction, OutboxRow } from "@matter/storage"
import { nextWebhookProbeFailureSchedule, WEBHOOK_ALERT_HISTORY_LIMIT, webhookProbeBackoffPolicy } from "./webhook-probe-policy.ts"
import { defaultWebhookHostResolver, normalizeWebhookAllowedHosts, webhookTargetError, type WebhookHostResolver } from "./webhook-target.ts"

export interface ChannelWebhookDispatcherOptions {
  readonly now?: () => number
  readonly fetch?: typeof globalThis.fetch
  readonly intervalMs?: number
  readonly timeoutMs?: number
  readonly maxAttempts?: number
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
  readonly maxDeliveriesPerTick?: number
  /** Unique dispatcher identity used for the database leader lease; defaults to a random per-instance id. */
  readonly ownerId?: string
  /** Leader lease duration in domain milliseconds; defaults to 30s. */
  readonly leaseTtlMs?: number
  /** Reservation of one in-flight delivery/probe attempt; must exceed timeoutMs so a healthy request is never reclaimed concurrently. Defaults to max(30s, timeoutMs + 5s). */
  readonly claimTtlMs?: number
  /** Random source for symmetric probe-failure jitter in [0,1); defaults to Math.random. Injected for deterministic tests. */
  readonly random?: () => number
  /** Deployment allowlist of non-public webhook hostnames; empty or omitted denies all non-public targets. */
  readonly webhookAllowedHosts?: readonly string[]
  /** Testable DNS resolver for dispatch-time target validation; defaults to node:dns.promises.lookup(all:true). */
  readonly resolveHost?: (hostname: string) => Promise<readonly string[]>
  readonly onError?: (error: unknown) => void
}

export interface ChannelWebhookTickResult {
  readonly scanned: number
  readonly enqueued: number
  readonly delivered: number
  readonly retried: number
  readonly dead: number
  readonly skipped: number
  readonly probesAttempted: number
  readonly probesSucceeded: number
  readonly probesFailed: number
  /** True when this dispatcher held the durable leader lease at the start of the tick. */
  readonly leader: boolean
  /** Fencing token for the held/renewed lease, or 0 for a follower. */
  readonly leaseToken: number
}

/** HMAC-SHA256 v1 signature over `${timestamp}.${rawBody}`. */
export function signWebhookPayload(secret: string, timestamp: number, rawBody: string): string {
  return createHmac("sha256", secret).update(`${String(timestamp)}.${rawBody}`).digest("hex")
}

function webhookFailureThreshold(policyJson: string | undefined): number {
  if (policyJson === undefined) return 1
  try {
    const raw = JSON.parse(policyJson) as { readonly webhookFailureThreshold?: unknown }
    return typeof raw.webhookFailureThreshold === "number" && Number.isSafeInteger(raw.webhookFailureThreshold) && raw.webhookFailureThreshold > 0 ? raw.webhookFailureThreshold : 1
  } catch { return 1 }
}

function webhookProbeInterval(policyJson: string | undefined): number {
  if (policyJson === undefined) return 0
  try {
    const raw = JSON.parse(policyJson) as { readonly webhookProbeIntervalMs?: unknown }
    return typeof raw.webhookProbeIntervalMs === "number" && Number.isSafeInteger(raw.webhookProbeIntervalMs) && raw.webhookProbeIntervalMs > 0 ? raw.webhookProbeIntervalMs : 0
  } catch { return 0 }
}

function subscribeEvent(record: ChannelWebhookRecord, event: OutboxRow): boolean {
  if (event.payload === null || typeof event.payload !== "object") return false
  const payload = event.payload as Record<string, unknown>
  if (payload["channelId"] !== record.channelId) return false
  if (record.purpose === "alerts") {
    // Dedicated notification endpoints receive only operational alert-opened events, never business content or their own alerts (bounded loops).
    if (event.type !== "channel/webhook-alert") return false
    if (payload["webhookId"] === record.id) return false
    return record.events.includes("*") || record.events.includes(event.type)
  }
  // Dispatcher/replay telemetry describes deliveries/alerts and must never be delivered as a new event to business wildcard subscribers (self-amplification).
  if (event.type.startsWith("channel/webhook-")) return false
  return record.events.includes("*") || record.events.includes(event.type)
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    signal.addEventListener("abort", done, { once: true })
  })
}

/** At-least-once dispatcher: signing secrets stay server-side; payloads contain only outbox summaries. */
export class ChannelWebhookDispatcher {
  private readonly db: MatterDb
  private readonly options: ChannelWebhookDispatcherOptions
  private readonly now: () => number
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly intervalMs: number
  private readonly timeoutMs: number
  private readonly maxAttempts: number
  private readonly retryBaseMs: number
  private readonly retryMaxMs: number
  private readonly maxDeliveriesPerTick: number
  private readonly ownerId: string
  private readonly leaseTtlMs: number
  private readonly claimTtlMs: number
  private readonly random: () => number
  private readonly webhookAllowedHosts: ReadonlySet<string>
  private readonly resolveHost: WebhookHostResolver

  constructor(db: MatterDb, options: ChannelWebhookDispatcherOptions = {}) {
    this.db = db
    this.options = options
    this.now = options.now ?? Date.now
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.intervalMs = options.intervalMs ?? 1_000
    this.timeoutMs = options.timeoutMs ?? 5_000
    this.maxAttempts = options.maxAttempts ?? 5
    this.retryBaseMs = options.retryBaseMs ?? 1_000
    this.retryMaxMs = options.retryMaxMs ?? 60_000
    this.maxDeliveriesPerTick = options.maxDeliveriesPerTick ?? 20
    this.ownerId = options.ownerId ?? `dispatcher-${randomUUID()}`
    this.leaseTtlMs = options.leaseTtlMs ?? 30_000
    this.claimTtlMs = options.claimTtlMs ?? Math.max(30_000, this.timeoutMs + 5_000)
    this.random = options.random ?? Math.random
    this.webhookAllowedHosts = normalizeWebhookAllowedHosts(options.webhookAllowedHosts)
    this.resolveHost = options.resolveHost ?? defaultWebhookHostResolver
    if (![this.intervalMs, this.timeoutMs, this.maxAttempts, this.retryBaseMs, this.retryMaxMs, this.maxDeliveriesPerTick, this.leaseTtlMs, this.claimTtlMs].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error("webhook dispatcher timing/retry limits must be positive integers")
    }
    if (this.ownerId.trim() === "") throw new Error("webhook dispatcher ownerId must be non-empty")
    if (this.claimTtlMs <= this.timeoutMs) throw new Error("webhook dispatcher claimTtlMs must exceed timeoutMs")
  }

  /** Persist one non-secret alert and retain only the newest bounded history for its channel. */
  private appendAlert(tx: MatterTransaction, input: {
    readonly workspaceId: string
    readonly channelId: string
    readonly subscriptionId: string
    readonly kind: ChannelWebhookAlertKind
    readonly payload: Readonly<Record<string, unknown>>
  }, time: number): void {
    const id = `WHA-${String(tx.sequences.next("channel_webhook_alert"))}`
    const alertPayload = { alertId: id, channelId: input.channelId, at: time, webhookId: input.subscriptionId, kind: input.kind, ...input.payload }
    tx.channelWebhooks.insertAlert({
      id, workspaceId: input.workspaceId, channelId: input.channelId, subscriptionId: input.subscriptionId,
      kind: input.kind, createdAt: time,
      payloadJson: JSON.stringify({ webhookId: input.subscriptionId, ...input.payload }),
    })
    tx.channelWebhooks.pruneAlerts(input.workspaceId, input.channelId, WEBHOOK_ALERT_HISTORY_LIMIT)
    // Only dedicated purpose=alerts subscriptions may forward this internal event; business subscriptions explicitly ignore all channel/webhook-* telemetry.
    tx.outbox.append({ type: "channel/webhook-alert", entityKind: "channel", entityId: input.channelId, actorId: "system:webhook-dispatcher", at: time, payload: alertPayload })
  }

  /**
   * Apply a definitive delivery outcome inside the caller's immediate transaction. The attempt
   * counter and replay generation fence settlement; only this path changes subscription failure streaks and emits telemetry.
   */
  private settleDelivery(
    tx: MatterTransaction,
    current: ChannelWebhookDeliveryRecord | undefined,
    input: { readonly success: boolean; readonly retryable: boolean; readonly attempt: number; readonly replayCount: number; readonly httpStatus?: number; readonly errorCode?: string },
    time: number,
  ): "delivered" | "retried" | "dead" | "stale" {
    if (current === undefined || current.status !== "pending" || current.attemptCount !== input.attempt || (current.replayCount ?? 0) !== input.replayCount) return "stale"
    let updated: ChannelWebhookDeliveryRecord
    if (input.success) {
      updated = { ...current, status: "delivered", attemptCount: input.attempt, nextAttemptAt: time, lastAttemptAt: time, ...(input.httpStatus === undefined ? {} : { lastHttpStatus: input.httpStatus }), deliveredAt: time, updatedAt: time }
      delete (updated as { lastError?: string }).lastError
    } else if (!input.retryable || input.attempt >= this.maxAttempts) {
      updated = { ...current, status: "dead", attemptCount: input.attempt, nextAttemptAt: time, lastAttemptAt: time, lastError: input.errorCode ?? "delivery_failed", updatedAt: time, ...(input.httpStatus === undefined ? {} : { lastHttpStatus: input.httpStatus }) }
      delete (updated as { deliveredAt?: number }).deliveredAt
    } else {
      const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** (input.attempt - 1)))
      updated = { ...current, status: "pending", attemptCount: input.attempt, nextAttemptAt: time + delay, lastAttemptAt: time, lastError: input.errorCode ?? "delivery_failed", updatedAt: time, ...(input.httpStatus === undefined ? {} : { lastHttpStatus: input.httpStatus }) }
    }
    tx.channelWebhooks.updateDelivery(updated)
    // Delivered resets the consecutive terminal-dead streak; a dead letter increments it and trips the configured fail-closed threshold.
    const subscription = tx.channelWebhooks.getSubscription(updated.subscriptionId)
    if (subscription?.enabled === true) {
      if (updated.status === "delivered") {
        if (subscription.consecutiveFailures > 0) tx.channelWebhooks.updateSubscriptionHealth(subscription.id, true, 0, time)
      } else if (updated.status === "dead") {
        const consecutiveFailures = subscription.consecutiveFailures + 1
        const threshold = webhookFailureThreshold(tx.agentChannels.get(updated.channelId)?.policyJson)
        const disable = consecutiveFailures >= threshold
        tx.channelWebhooks.updateSubscriptionHealth(subscription.id, !disable, consecutiveFailures, time)
        if (disable) {
          const probeInterval = webhookProbeInterval(tx.agentChannels.get(updated.channelId)?.policyJson)
          const nextProbeAt = probeInterval > 0 ? time + probeInterval : undefined
          tx.channelWebhooks.updateSubscriptionProbe(subscription.id, 0, nextProbeAt, time)
          this.appendAlert(tx, {
            workspaceId: updated.workspaceId, channelId: updated.channelId, subscriptionId: subscription.id, kind: "auto_disabled",
            payload: {
              deliveryId: updated.id, eventType: updated.eventType, attemptCount: updated.attemptCount, consecutiveFailures, threshold,
              reason: "dead_delivery",
              ...(nextProbeAt === undefined ? {} : { nextProbeAt }),
              ...(updated.lastHttpStatus === undefined ? {} : { lastHttpStatus: updated.lastHttpStatus }),
              ...(updated.lastError === undefined ? {} : { lastError: updated.lastError }),
            },
          }, time)
          tx.outbox.append({
            type: "channel/webhook-disabled", entityKind: "channel", entityId: updated.channelId, actorId: "system:webhook-dispatcher", at: time,
            payload: {
              channelId: updated.channelId, webhookId: subscription.id, enabled: false, reason: "dead_delivery", by: "system:webhook-dispatcher", at: time,
              deliveryId: updated.id, eventType: updated.eventType, attemptCount: updated.attemptCount, consecutiveFailures, threshold,
              ...(nextProbeAt === undefined ? {} : { nextProbeAt }),
              ...(updated.lastHttpStatus === undefined ? {} : { lastHttpStatus: updated.lastHttpStatus }),
              ...(updated.lastError === undefined ? {} : { lastError: updated.lastError }),
            },
          })
        }
      }
    }
    // Delivery-state changes wake native/SSE subscribers; only identifiers and bounded status metadata, never payload/body or signing secret.
    tx.outbox.append({
      type: "channel/webhook-delivery", entityKind: "channel", entityId: updated.channelId, actorId: "system:webhook-dispatcher", at: time,
      payload: {
        channelId: updated.channelId, deliveryId: updated.id, subscriptionId: updated.subscriptionId, eventType: updated.eventType,
        status: updated.status, attemptCount: updated.attemptCount, nextAttemptAt: updated.nextAttemptAt,
        replayCount: updated.replayCount ?? 0,
        ...(updated.lastReplayedAt === undefined ? {} : { lastReplayedAt: updated.lastReplayedAt }),
        ...(updated.lastHttpStatus === undefined ? {} : { lastHttpStatus: updated.lastHttpStatus }),
        ...(updated.lastError === undefined ? {} : { lastError: updated.lastError }),
        ...(updated.deliveredAt === undefined ? {} : { deliveredAt: updated.deliveredAt }),
      },
    })
    return updated.status === "delivered" ? "delivered" : updated.status === "dead" ? "dead" : "retried"
  }

  /** Acquire leadership when the durable lease is absent/expired or renew it if this dispatcher already owns it. */
  private acquireLease(at: number): ChannelWebhookDispatcherLease | undefined {
    return this.db.transaction((tx) => {
      const current = tx.channelWebhooks.getDispatcherLease()
      if (current !== undefined && current.leaseExpiresAt > at && current.ownerId !== this.ownerId) return undefined
      const takeover = current === undefined || current.leaseExpiresAt <= at || current.ownerId !== this.ownerId
      const next: ChannelWebhookDispatcherLease = {
        ownerId: this.ownerId,
        fencingToken: current === undefined ? 1 : takeover ? current.fencingToken + 1 : current.fencingToken,
        leaseExpiresAt: at + this.leaseTtlMs,
        acquiredAt: takeover ? at : current.acquiredAt,
        renewedAt: at,
      }
      tx.channelWebhooks.putDispatcherLease(next)
      return next
    })
  }

  /**
   * Acquire/renew the durable dispatcher lease, scan new outbox rows, then send due deliveries and
   * recovery probes one at a time. Each network attempt is reserved in the database first; the
   * attempt counter fences its completion, so a stale leader can never overwrite a reclaimed item.
   */
  async tick(time = this.now()): Promise<ChannelWebhookTickResult> {
    const clock = Math.max(time, this.now())
    const lease = this.acquireLease(clock)
    if (lease === undefined) {
      return { scanned: 0, enqueued: 0, delivered: 0, retried: 0, dead: 0, skipped: 0, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0, leader: false, leaseToken: 0 }
    }
    let leader = true
    const queued = this.db.transaction((tx) => {
      const current = tx.channelWebhooks.getDispatcherLease()
      if (current === undefined || current.ownerId !== this.ownerId || current.fencingToken !== lease.fencingToken || current.leaseExpiresAt <= clock) return { scanned: 0, enqueued: 0 }
      let scanned = 0
      let enqueued = 0
      for (const subscription of tx.channelWebhooks.listEnabledSubscriptions()) {
        let cursor = subscription.lastScannedSeq
        const floor = tx.outbox.minSeq()
        if (cursor < floor - 1) {
          const headBeforeReset = tx.outbox.head()
          const fromSeq = cursor + 1
          const droppedCount = floor - 1 - cursor
          cursor = floor - 1
          tx.outbox.append({
            type: "channel/webhook-cursor-reset", entityKind: "channel", entityId: subscription.channelId,
            actorId: "system:webhook-dispatcher", at: time,
            payload: {
              channelId: subscription.channelId, webhookId: subscription.id, reason: "outbox_retention_gap",
              fromSeq, floorSeq: floor, headSeq: headBeforeReset, droppedCount,
            },
          })
        }
        const head = tx.outbox.head()
        if (cursor >= head) {
          if (cursor !== subscription.lastScannedSeq) tx.channelWebhooks.setSubscriptionCursor(subscription.id, cursor, time)
          continue
        }
        const rows = tx.outbox.since(cursor, 200)
        let advanced = cursor
        for (const event of rows) {
          if (event.seq > head) break
          advanced = Math.max(advanced, event.seq)
          scanned += 1
          if (!subscribeEvent(subscription, event)) continue
          const id = `${subscription.id}:${String(event.seq)}`
          if (tx.channelWebhooks.getDelivery(id) !== undefined) continue
          tx.channelWebhooks.insertDelivery({
            id, workspaceId: subscription.workspaceId, subscriptionId: subscription.id, channelId: subscription.channelId,
            eventSeq: event.seq, eventType: event.type, payloadJson: JSON.stringify(event.payload ?? {}), status: "pending",
            attemptCount: 0, nextAttemptAt: time, createdAt: time, updatedAt: time,
          })
          enqueued += 1
        }
        tx.channelWebhooks.setSubscriptionCursor(subscription.id, advanced, time)
      }
      return { scanned, enqueued }
    })
    let delivered = 0
    let retried = 0
    let dead = 0
    let skipped = 0
    let probesAttempted = 0
    let probesSucceeded = 0
    let probesFailed = 0
    const due = this.db.read(tx => tx.channelWebhooks.listDueDeliveries(time, this.maxDeliveriesPerTick))
    for (const candidate of due) {
      if (!leader) break
      const claimed = this.db.transaction((tx): { readonly attempt?: ChannelWebhookDeliveryRecord; readonly target?: ChannelWebhookRecord; readonly lostLeadership?: boolean } => {
        // Re-evaluate the live clock for each claim: a long tick renews its lease per attempt instead of pinning expiry to tick start.
        const stepAt = Math.max(time, this.now())
        const currentLease = tx.channelWebhooks.getDispatcherLease()
        if (currentLease === undefined || currentLease.ownerId !== this.ownerId || currentLease.fencingToken !== lease.fencingToken || currentLease.leaseExpiresAt <= stepAt) return { lostLeadership: true }
        tx.channelWebhooks.putDispatcherLease({ ...currentLease, leaseExpiresAt: stepAt + this.leaseTtlMs, renewedAt: stepAt })
        const delivery = tx.channelWebhooks.getDelivery(candidate.id)
        if (delivery === undefined || delivery.status !== "pending" || delivery.attemptCount !== candidate.attemptCount || delivery.nextAttemptAt > stepAt) return {}
        const active = tx.channelWebhooks.getSubscription(delivery.subscriptionId)
        if (active === undefined || !active.enabled || active.id !== delivery.subscriptionId || active.channelId !== delivery.channelId) {
          skipped += 1
          return {}
        }
        // A crash after reserving the final allowed attempt leaves pending state until this visibility deadline. Never send a further HTTP attempt.
        if (delivery.attemptCount >= this.maxAttempts) {
          const outcome = this.settleDelivery(tx, delivery, { success: false, retryable: false, attempt: delivery.attemptCount, replayCount: delivery.replayCount ?? 0, errorCode: "delivery_attempts_exhausted" }, stepAt)
          if (outcome === "dead") dead += 1
          return {}
        }
        const attemptRecord: ChannelWebhookDeliveryRecord = { ...delivery, attemptCount: delivery.attemptCount + 1, nextAttemptAt: stepAt + this.claimTtlMs, lastAttemptAt: stepAt, updatedAt: stepAt }
        tx.channelWebhooks.updateDelivery(attemptRecord)
        return { attempt: attemptRecord, target: active }
      })
      const attemptRecord = claimed.attempt
      const target = claimed.target
      if (attemptRecord === undefined || target === undefined) {
        // A claim transaction reports loss explicitly; other empty results are inactive/superseded candidates.
        if (claimed.lostLeadership === true) leader = false
        continue
      }
      const attempt = attemptRecord.attemptCount
      const targetError = await webhookTargetError(target.url, { allowedHosts: this.webhookAllowedHosts, resolveHost: this.resolveHost })
      if (targetError !== undefined) {
        const settledAt = Math.max(time, this.now())
        const outcome = this.db.transaction(tx => this.settleDelivery(tx, tx.channelWebhooks.getDelivery(attemptRecord.id), { success: false, retryable: false, attempt, replayCount: attemptRecord.replayCount ?? 0, errorCode: targetError }, settledAt))
        if (outcome === "dead") dead += 1
        continue
      }
      // The request may be sent after earlier attempts in this tick took time; sign with the current domain clock.
      const sentAt = Math.max(time, this.now())
      const timestamp = Math.floor(sentAt / 1_000)
      const rawBody = JSON.stringify({ id: attemptRecord.id, type: attemptRecord.eventType, channelId: attemptRecord.channelId, createdAt: attemptRecord.createdAt, data: JSON.parse(attemptRecord.payloadJson) as unknown })
      const signature = signWebhookPayload(target.secret, timestamp, rawBody)
      let httpStatus: number | undefined
      let errorCode: string | undefined
      let retryable = false
      let success = false
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, this.timeoutMs)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const response = await this.fetchImpl(target.url, {
          method: "POST", redirect: "manual", signal: controller.signal,
          headers: {
            "content-type": "application/json", "user-agent": "Matter-Agent-Channel-Webhook/1",
            "matter-webhook-id": attemptRecord.id, "matter-event-type": attemptRecord.eventType, "matter-delivery-attempt": String(attempt),
            "matter-timestamp": String(timestamp), "matter-signature": `t=${String(timestamp)},v1=${signature}`,
          },
          body: rawBody,
        })
        httpStatus = response.status
        try { await response.body?.cancel() } catch {}
        success = httpStatus >= 200 && httpStatus < 300
        retryable = httpStatus === 408 || httpStatus === 429 || httpStatus >= 500
        if (!success) errorCode = `http_${String(httpStatus)}`
      } catch (error: unknown) {
        errorCode = error instanceof Error && error.name === "AbortError" ? "delivery_timeout" : "delivery_transport_failed"
        retryable = true
      } finally { clearTimeout(timer) }
      // A slow response/timeout must not be dated at the tick start: backoff and alerts use the settlement time.
      const settledAt = Math.max(time, this.now())
      const outcome = this.db.transaction(tx => this.settleDelivery(tx, tx.channelWebhooks.getDelivery(attemptRecord.id), { success, retryable, attempt, replayCount: attemptRecord.replayCount ?? 0, ...(httpStatus === undefined ? {} : { httpStatus }), ...(errorCode === undefined ? {} : { errorCode }) }, settledAt))
      if (outcome === "delivered") delivered += 1
      else if (outcome === "retried") retried += 1
      else if (outcome === "dead") dead += 1
    }
    const dueProbeAt = Math.max(time, this.now())
    const dueProbes = this.db.read(tx => tx.channelWebhooks.listDueProbeSubscriptions(dueProbeAt, this.maxDeliveriesPerTick))
    for (const listed of dueProbes) {
      if (!leader) break
      const reservation = this.db.transaction((tx): { readonly current?: ChannelWebhookRecord; readonly claimExpiresAt?: number; readonly lostLeadership?: boolean } => {
        const probeAt = Math.max(time, this.now())
        const claimExpiresAt = probeAt + this.claimTtlMs
        const currentLease = tx.channelWebhooks.getDispatcherLease()
        if (currentLease === undefined || currentLease.ownerId !== this.ownerId || currentLease.fencingToken !== lease.fencingToken || currentLease.leaseExpiresAt <= probeAt) return { lostLeadership: true }
        const latest = tx.channelWebhooks.getSubscription(listed.id)
        if (latest === undefined || latest.enabled || latest.nextProbeAt === undefined || latest.nextProbeAt !== listed.nextProbeAt || latest.probeFailures !== listed.probeFailures || latest.nextProbeAt > probeAt) return {}
        // Policy fallback: a disabled probe interval means stale schedules must never send, even before any cleanup.
        if (webhookProbeInterval(tx.agentChannels.get(latest.channelId)?.policyJson) <= 0) {
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, 0, undefined, probeAt)
          return {}
        }
        tx.channelWebhooks.putDispatcherLease({ ...currentLease, leaseExpiresAt: probeAt + this.leaseTtlMs, renewedAt: probeAt })
        // Reserve the due probe by moving its next time to the claim deadline; probeFailures advances only after a definitive result.
        tx.channelWebhooks.updateSubscriptionProbe(latest.id, latest.probeFailures, claimExpiresAt, probeAt)
        return { current: { ...latest, nextProbeAt: claimExpiresAt }, claimExpiresAt }
      })
      if (reservation.current === undefined || reservation.claimExpiresAt === undefined) {
        if (reservation.lostLeadership === true) leader = false
        continue
      }
      const current = reservation.current
      const claimExpiresAt = reservation.claimExpiresAt
      probesAttempted += 1
      const probeAttempt = current.probeFailures + 1
      const targetError = await webhookTargetError(current.url, { allowedHosts: this.webhookAllowedHosts, resolveHost: this.resolveHost })
      if (targetError !== undefined) {
        this.db.transaction((tx) => {
          const latest = tx.channelWebhooks.getSubscription(current.id)
          // Only the dispatcher holding this exact claim may settle the probe.
          if (latest === undefined || latest.enabled || latest.nextProbeAt !== claimExpiresAt) return
          const probeSettledAt = Math.max(time, this.now())
          const probeFailures = latest.probeFailures + 1
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, probeFailures, undefined, probeSettledAt)
          probesFailed += 1
          this.appendAlert(tx, {
            workspaceId: latest.workspaceId, channelId: latest.channelId, subscriptionId: latest.id, kind: "probe_failed",
            payload: { probeAttempt, probeFailures, reason: "target_forbidden", lastError: targetError },
          }, probeSettledAt)
          tx.outbox.append({
            type: "channel/webhook-probe-failed", entityKind: "channel", entityId: latest.channelId, actorId: "system:webhook-dispatcher", at: probeSettledAt,
            payload: {
              channelId: latest.channelId, webhookId: latest.id, enabled: false, probeAttempt, probeFailures, reason: "target_forbidden", lastError: targetError, by: "system:webhook-dispatcher", at: probeSettledAt,
            },
          })
        })
        continue
      }
      const probeSentAt = Math.max(time, this.now())
      const timestamp = Math.floor(probeSentAt / 1_000)
      const probeId = `probe:${current.id}:${String(probeSentAt)}:${String(probeAttempt)}`
      // Synthetic signed health probe uses the current subscription URL/secret; it never enters the business delivery/usage ledger.
      const rawBody = JSON.stringify({ id: probeId, type: "webhook/probe", channelId: current.channelId, createdAt: probeSentAt, data: { probe: true, attempt: probeAttempt } })
      const signature = signWebhookPayload(current.secret, timestamp, rawBody)
      let httpStatus: number | undefined
      let errorCode: string | undefined
      let success = false
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, this.timeoutMs)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const response = await this.fetchImpl(current.url, {
          method: "POST", redirect: "manual", signal: controller.signal,
          headers: {
            "content-type": "application/json", "user-agent": "Matter-Agent-Channel-Webhook/1",
            "matter-webhook-id": probeId, "matter-event-type": "webhook/probe", "matter-delivery-attempt": String(probeAttempt),
            "matter-timestamp": String(timestamp), "matter-signature": `t=${String(timestamp)},v1=${signature}`,
          },
          body: rawBody,
        })
        httpStatus = response.status
        try { await response.body?.cancel() } catch {}
        success = httpStatus >= 200 && httpStatus < 300
        if (!success) errorCode = `http_${String(httpStatus)}`
      } catch (error: unknown) {
        errorCode = error instanceof Error && error.name === "AbortError" ? "probe_timeout" : "probe_transport_failed"
      } finally { clearTimeout(timer) }
      this.db.transaction((tx) => {
        const latest = tx.channelWebhooks.getSubscription(current.id)
        // Only the dispatcher holding this exact claim may settle the probe.
        if (latest === undefined || latest.enabled || latest.nextProbeAt !== claimExpiresAt) return
        const probeSettledAt = Math.max(time, this.now())
        const interval = webhookProbeInterval(tx.agentChannels.get(latest.channelId)?.policyJson)
        // Probing was disabled while this attempt was in flight: never auto-enable from a stale probe.
        if (interval <= 0) {
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, 0, undefined, probeSettledAt)
          return
        }
        if (success) {
          const failedProbes = latest.probeFailures
          tx.channelWebhooks.updateSubscriptionHealth(latest.id, true, 0, probeSettledAt)
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, 0, undefined, probeSettledAt)
          probesSucceeded += 1
          this.appendAlert(tx, {
            workspaceId: latest.workspaceId, channelId: latest.channelId, subscriptionId: latest.id, kind: "probe_recovered",
            payload: { probeAttempt, failedProbes, reason: "probe_succeeded", ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }) },
          }, probeSettledAt)
          tx.outbox.append({
            type: "channel/webhook-enabled", entityKind: "channel", entityId: latest.channelId, actorId: "system:webhook-dispatcher", at: probeSettledAt,
            payload: { channelId: latest.channelId, webhookId: latest.id, enabled: true, consecutiveFailures: 0, probeFailures: 0, probeAttempt, reason: "probe_succeeded", by: "system:webhook-dispatcher", at: probeSettledAt },
          })
        } else {
          const probeFailures = latest.probeFailures + 1
          const backoff = webhookProbeBackoffPolicy(tx.agentChannels.get(latest.channelId)?.policyJson)
          const schedule = nextWebhookProbeFailureSchedule({ ...backoff, baseMs: interval }, probeFailures, probeSettledAt, this.random())
          const nextProbeAt = schedule.nextProbeAt
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, probeFailures, nextProbeAt, probeSettledAt)
          probesFailed += 1
          this.appendAlert(tx, {
            workspaceId: latest.workspaceId, channelId: latest.channelId, subscriptionId: latest.id, kind: "probe_failed",
            payload: {
              probeAttempt, probeFailures, nominalDelayMs: schedule.nominalDelayMs, jitterMs: schedule.jitterMs, delayMs: schedule.delayMs, capped: schedule.capped,
              reason: "probe_failed",
              ...(nextProbeAt === undefined ? {} : { nextProbeAt }),
              ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }),
              ...(errorCode === undefined ? {} : { lastError: errorCode }),
            },
          }, probeSettledAt)
          tx.outbox.append({
            type: "channel/webhook-probe-failed", entityKind: "channel", entityId: latest.channelId, actorId: "system:webhook-dispatcher", at: probeSettledAt,
            payload: {
              channelId: latest.channelId, webhookId: latest.id, enabled: false, probeAttempt, probeFailures, nominalDelayMs: schedule.nominalDelayMs, jitterMs: schedule.jitterMs, delayMs: schedule.delayMs, capped: schedule.capped, reason: "probe_failed", by: "system:webhook-dispatcher", at: probeSettledAt,
              ...(nextProbeAt === undefined ? {} : { nextProbeAt }),
              ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }),
              ...(errorCode === undefined ? {} : { lastError: errorCode }),
            },
          })
        }
      })
    }
    const held = leader && this.db.read((tx) => {
      const currentLease = tx.channelWebhooks.getDispatcherLease()
      const endClock = Math.max(time, this.now())
      return currentLease !== undefined && currentLease.ownerId === this.ownerId && currentLease.fencingToken === lease.fencingToken && currentLease.leaseExpiresAt > endClock
    })
    return { ...queued, delivered, retried, dead, skipped, probesAttempted, probesSucceeded, probesFailed, leader: held, leaseToken: held ? lease.fencingToken : 0 }
  }

  /**
   * Voluntarily expire this dispatcher's lease on graceful shutdown so a successor can lead on
   * its next tick instead of waiting for the TTL. Never touches another owner's lease.
   */
  releaseLeadership(): boolean {
    const at = this.now()
    return this.db.transaction((tx) => {
      const current = tx.channelWebhooks.getDispatcherLease()
      if (current === undefined || current.ownerId !== this.ownerId || current.leaseExpiresAt <= at) return false
      // Expiry zero is the durable "released" marker; the fencing token stays monotonic for the next owner.
      tx.channelWebhooks.putDispatcherLease({ ...current, leaseExpiresAt: 0, renewedAt: at })
      return true
    })
  }

  /** Periodic Host maintenance loop; multiple Hosts may run it, but only the durable lease holder scans/sends. */
  async run(signal: AbortSignal): Promise<void> {
    try {
      while (!signal.aborted) {
        try { await this.tick() } catch (error: unknown) { this.options.onError?.(error) }
        if (!signal.aborted) await wait(this.intervalMs, signal)
      }
    } finally {
      try { this.releaseLeadership() } catch (error: unknown) { this.options.onError?.(error) }
    }
  }
}

export function createChannelWebhookDispatcher(db: MatterDb, options: ChannelWebhookDispatcherOptions = {}): ChannelWebhookDispatcher {
  return new ChannelWebhookDispatcher(db, options)
}
