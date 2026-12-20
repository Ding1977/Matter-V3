/** Signed, retrying webhook delivery driven by the Matter Host from the durable outbox. */

import { createHmac } from "node:crypto"
import type { ChannelWebhookDeliveryRecord, ChannelWebhookRecord, MatterDb, OutboxRow } from "@matter/storage"

export interface ChannelWebhookDispatcherOptions {
  readonly now?: () => number
  readonly fetch?: typeof globalThis.fetch
  readonly intervalMs?: number
  readonly timeoutMs?: number
  readonly maxAttempts?: number
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
  readonly maxDeliveriesPerTick?: number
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
  // Dispatcher/replay telemetry describes deliveries and must never be delivered as a new event to wildcard subscribers (self-amplification).
  if (event.type.startsWith("channel/webhook-")) return false
  if ((event.payload as Record<string, unknown>)["channelId"] !== record.channelId) return false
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
  private readonly now: () => number
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly intervalMs: number
  private readonly timeoutMs: number
  private readonly maxAttempts: number
  private readonly retryBaseMs: number
  private readonly retryMaxMs: number
  private readonly maxDeliveriesPerTick: number

  constructor(private readonly db: MatterDb, private readonly options: ChannelWebhookDispatcherOptions = {}) {
    this.now = options.now ?? Date.now
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.intervalMs = options.intervalMs ?? 1_000
    this.timeoutMs = options.timeoutMs ?? 5_000
    this.maxAttempts = options.maxAttempts ?? 5
    this.retryBaseMs = options.retryBaseMs ?? 1_000
    this.retryMaxMs = options.retryMaxMs ?? 60_000
    this.maxDeliveriesPerTick = options.maxDeliveriesPerTick ?? 20
    if (![this.intervalMs, this.timeoutMs, this.maxAttempts, this.retryBaseMs, this.retryMaxMs, this.maxDeliveriesPerTick].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error("webhook dispatcher timing/retry limits must be positive integers")
    }
  }

  /** Scan new outbox rows for enabled subscriptions, enqueue channel-filtered pending deliveries, then attempt due HTTP sends. */
  async tick(time = this.now()): Promise<ChannelWebhookTickResult> {
    const queued = this.db.transaction((tx) => {
      let scanned = 0
      let enqueued = 0
      for (const subscription of tx.channelWebhooks.listEnabledSubscriptions()) {
        const head = tx.outbox.head()
        let cursor = subscription.lastScannedSeq
        if (cursor >= head) continue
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
        // A retention gap may leave no rows after cursor; jump to head rather than rescan forever.
        if (rows.length === 0) advanced = head
        tx.channelWebhooks.setSubscriptionCursor(subscription.id, advanced, time)
      }
      return { scanned, enqueued }
    })
    const due = this.db.read(tx => tx.channelWebhooks.listDueDeliveries(time, this.maxDeliveriesPerTick))
    let delivered = 0
    let retried = 0
    let dead = 0
    let skipped = 0
    for (const delivery of due) {
      const active = this.db.read(tx => tx.channelWebhooks.getSubscription(delivery.subscriptionId))
      const activeDelivery = this.db.read(tx => tx.channelWebhooks.getDelivery(delivery.id))
      if (active === undefined || !active.enabled || active.id !== delivery.subscriptionId || active.channelId !== delivery.channelId || activeDelivery?.status !== "pending") {
        skipped += 1
        continue
      }
      const attempt = delivery.attemptCount + 1
      const timestamp = Math.floor(time / 1_000)
      const rawBody = JSON.stringify({ id: delivery.id, type: delivery.eventType, channelId: delivery.channelId, createdAt: delivery.createdAt, data: JSON.parse(delivery.payloadJson) as unknown })
      const signature = signWebhookPayload(active.secret, timestamp, rawBody)
      let httpStatus: number | undefined
      let errorCode: string | undefined
      let retryable = false
      let success = false
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, this.timeoutMs)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const response = await this.fetchImpl(active.url, {
          method: "POST", redirect: "manual", signal: controller.signal,
          headers: {
            "content-type": "application/json", "user-agent": "Matter-Agent-Channel-Webhook/1",
            "matter-webhook-id": delivery.id, "matter-event-type": delivery.eventType, "matter-delivery-attempt": String(attempt),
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
      this.db.transaction((tx) => {
        const current = tx.channelWebhooks.getDelivery(delivery.id)
        if (current === undefined || current.status !== "pending") return
        let updated: ChannelWebhookDeliveryRecord
        if (success) {
          updated = { ...current, status: "delivered", attemptCount: attempt, nextAttemptAt: time, lastAttemptAt: time, ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }), deliveredAt: time, updatedAt: time }
          delete (updated as { lastError?: string }).lastError
          delivered += 1
        } else if (!retryable || attempt >= this.maxAttempts) {
          updated = { ...current, status: "dead", attemptCount: attempt, nextAttemptAt: time, lastAttemptAt: time, lastError: errorCode ?? "delivery_failed", updatedAt: time, ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }) }
          delete (updated as { deliveredAt?: number }).deliveredAt
          dead += 1
        } else {
          const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** (attempt - 1)))
          updated = { ...current, status: "pending", attemptCount: attempt, nextAttemptAt: time + delay, lastAttemptAt: time, lastError: errorCode ?? "delivery_failed", updatedAt: time, ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }) }
          retried += 1
        }
        tx.channelWebhooks.updateDelivery(updated)
        // Delivered resets the consecutive terminal-dead streak; a dead letter increments it and trips the configured fail-closed threshold.
        const subscription = tx.channelWebhooks.getSubscription(delivery.subscriptionId)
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
      })
    }
    let probesAttempted = 0
    let probesSucceeded = 0
    let probesFailed = 0
    const dueProbes = this.db.read(tx => tx.channelWebhooks.listDueProbeSubscriptions(time, this.maxDeliveriesPerTick))
    for (const listed of dueProbes) {
      const current = this.db.read(tx => tx.channelWebhooks.getSubscription(listed.id))
      if (current === undefined || current.enabled || current.nextProbeAt === undefined || current.nextProbeAt > time) continue
      probesAttempted += 1
      const probeAttempt = current.probeFailures + 1
      const timestamp = Math.floor(time / 1_000)
      const probeId = `probe:${current.id}:${String(time)}:${String(probeAttempt)}`
      // Synthetic signed health probe uses the current subscription URL/secret; it never enters the business delivery/usage ledger.
      const rawBody = JSON.stringify({ id: probeId, type: "webhook/probe", channelId: current.channelId, createdAt: time, data: { probe: true, attempt: probeAttempt } })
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
        const latest = tx.channelWebhooks.getSubscription(listed.id)
        if (latest === undefined || latest.enabled || latest.nextProbeAt === undefined) return
        if (success) {
          tx.channelWebhooks.updateSubscriptionHealth(latest.id, true, 0, time)
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, 0, undefined, time)
          probesSucceeded += 1
          tx.outbox.append({
            type: "channel/webhook-enabled", entityKind: "channel", entityId: latest.channelId, actorId: "system:webhook-dispatcher", at: time,
            payload: { channelId: latest.channelId, webhookId: latest.id, enabled: true, consecutiveFailures: 0, probeFailures: 0, probeAttempt, reason: "probe_succeeded", by: "system:webhook-dispatcher", at: time },
          })
        } else {
          const probeFailures = latest.probeFailures + 1
          const interval = webhookProbeInterval(tx.agentChannels.get(latest.channelId)?.policyJson)
          const nextProbeAt = interval > 0 ? time + interval : undefined
          tx.channelWebhooks.updateSubscriptionProbe(latest.id, probeFailures, nextProbeAt, time)
          probesFailed += 1
          tx.outbox.append({
            type: "channel/webhook-probe-failed", entityKind: "channel", entityId: latest.channelId, actorId: "system:webhook-dispatcher", at: time,
            payload: {
              channelId: latest.channelId, webhookId: latest.id, enabled: false, probeAttempt, probeFailures, reason: "probe_failed", by: "system:webhook-dispatcher", at: time,
              ...(nextProbeAt === undefined ? {} : { nextProbeAt }),
              ...(httpStatus === undefined ? {} : { lastHttpStatus: httpStatus }),
              ...(errorCode === undefined ? {} : { lastError: errorCode }),
            },
          })
        }
      })
    }
    return { ...queued, delivered, retried, dead, skipped, probesAttempted, probesSucceeded, probesFailed }
  }

  /** Periodic Host maintenance loop; one dispatcher per database avoids duplicate concurrent scans/sends. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try { await this.tick() } catch (error: unknown) { this.options.onError?.(error) }
      if (!signal.aborted) await wait(this.intervalMs, signal)
    }
  }
}

export function createChannelWebhookDispatcher(db: MatterDb, options: ChannelWebhookDispatcherOptions = {}): ChannelWebhookDispatcher {
  return new ChannelWebhookDispatcher(db, options)
}
