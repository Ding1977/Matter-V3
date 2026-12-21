import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ChannelError, createAgentChannelService, createChannelWebhookDispatcher, signWebhookPayload, WEBHOOK_ALERT_HISTORY_LIMIT, WEBHOOK_MAX_REPLAYS, WEBHOOK_PROBE_JITTER_PERCENT, WEBHOOK_PROBE_MAX_INTERVAL_MS, WEBHOOK_REPLAY_COOLDOWN_MS, nextWebhookProbeFailureSchedule, webhookProbeBackoffPolicy, type AgentChannelService, type ChannelMember } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const resolvePublicHost = async (_hostname: string): Promise<readonly string[]> => ["93.184.216.34"]
const flushMicrotasks = async (): Promise<void> => { for (let index = 0; index < 4; index += 1) await Promise.resolve() }

function setup(options: { readonly webhookAllowedHosts?: readonly string[] } = {}): { db: MatterDb; channel: AgentChannelService; advance(ms: number): void; now(): number; channelId: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-webhook-"))
  dirs.push(dir)
  let clock = 1_000
  const file = join(dir, "matter.sqlite")
  const db = openMatterDb({ file, workspaceId: "WS-1", now: () => clock })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1", now: () => clock, ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }) })
  const created = channel.createChannel(OWNER, { requestId: "ch", name: "hooks" })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  return { db, channel, channelId: created.id, advance(ms) { clock += ms }, now: () => clock, file }
}

function expectCode(fn: () => unknown, code: string): void {
  try { fn(); throw new Error("expected ChannelError") } catch (error) {
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe(code)
  }
}

describe("Agent Channel webhook registration", () => {
  it("requires channel.manage ownership, returns the signing secret once, validates URLs/events, and removes subscriptions with deliveries", () => {
    const { db, channel, channelId } = setup({ webhookAllowedHosts: ["127.0.0.1"] })
    expectCode(() => channel.registerWebhook(WORKER, { channelId: "CHN-1", url: "https://receiver.example/hook" }), "channel/forbidden")
    expectCode(() => channel.registerWebhook(OWNER, { channelId: "CHN-1", url: "http://receiver.example/hook" }), "channel/invalid-request")
    expectCode(() => channel.registerWebhook(OWNER, { channelId: "CHN-1", url: "https://user:pass@receiver.example/hook" }), "channel/invalid-request")
    expectCode(() => channel.registerWebhook(OWNER, { channelId: "CHN-1", url: "https://receiver.example/hook", events: [] }), "channel/invalid-request")
    expectCode(() => channel.registerWebhook(OWNER, { channelId: "CHN-1", url: "https://receiver.example/hook", events: ["issue/created"] }), "channel/invalid-request")
    const registered = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/hook", events: ["channel/message", "handoff/queued"] })
    expect(registered.webhook).toMatchObject({ id: "WHK-1", channelId: "CHN-1", url: "https://receiver.example/hook", events: ["channel/message", "handoff/queued"], enabled: true, createdBy: "USR-A" })
    expect(registered.signingSecret).toMatch(/^whsec_[A-Za-z0-9_-]+$/)
    expect(registered.webhook).not.toHaveProperty("secret")
    expect(registered.webhook).not.toHaveProperty("signingSecret")
    const list = channel.listWebhooks(WORKER, channelId)
    expect(list).toEqual([registered.webhook])
    expect(JSON.stringify(list)).not.toContain(registered.signingSecret)
    expect(db.read(tx => tx.channelWebhooks.getSubscription("WHK-1")?.secret)).toBe(registered.signingSecret)
    const loopback = channel.registerWebhook(OWNER, { channelId, url: "http://127.0.0.1:7555/hook#fragment" })
    expect(loopback.webhook).toMatchObject({ id: "WHK-2", url: "http://127.0.0.1:7555/hook", events: ["*"] })
    channel.postMessage(OWNER, { requestId: "m1", channelId, bodyMd: "hook setup note" })
    channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/all" })
    expect(channel.listWebhookDeliveries(WORKER, channelId)).toEqual([])
    expectCode(() => channel.removeWebhook(WORKER, channelId, registered.webhook.id), "channel/forbidden")
    expect(channel.removeWebhook(OWNER, channelId, registered.webhook.id)).toBe(true)
    expect(channel.removeWebhook(OWNER, channelId, registered.webhook.id)).toBe(false)
    expect(channel.listWebhooks(OWNER, channelId).map(w => w.id)).toEqual(["WHK-2", "WHK-3"])
    db.close()
  })

  it("delivers only channel-filtered summaries with verifiable HMAC signatures and never includes message bodies", async () => {
    const { db, channel, channelId, now } = setup()
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/hook", events: ["channel/message", "handoff/queued"] })
    channel.postMessage(OWNER, { requestId: "secret-message", channelId, bodyMd: "SENSITIVE-BODY-NOT-FOR-WEBHOOK" })
    channel.requestHandoff(OWNER, { requestId: "task", channelId, assigneeId: WORKER.memberId, bodyMd: "SENSITIVE-TASK-BODY" })
    // Another channel's event advances the global outbox but must not be delivered to this subscription.
    channel.createChannel(OWNER, { requestId: "other-channel", name: "other" })
    const calls: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(input), init: init ?? {} }); return new Response(null, { status: 204 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    const result = await dispatcher.tick(now())
    expect(result).toMatchObject({ enqueued: 2, delivered: 2, retried: 0, dead: 0 })
    expect(calls).toHaveLength(2)
    const types: string[] = []
    for (const call of calls) {
      expect(call.url).toBe("https://receiver.example/hook")
      expect(call.init.method).toBe("POST")
      const headers = call.init.headers as Record<string, string>
      const body = String(call.init.body)
      const envelope = JSON.parse(body) as { id: string; type: string; channelId: string; data: Record<string, unknown> }
      types.push(envelope.type)
      expect(envelope.channelId).toBe(channelId)
      expect(body).not.toContain("SENSITIVE-BODY-NOT-FOR-WEBHOOK")
      expect(body).not.toContain("SENSITIVE-TASK-BODY")
      expect(body).not.toContain(signingSecret)
      expect(headers["matter-webhook-id"]).toBe(envelope.id)
      const timestamp = Number(headers["matter-timestamp"])
      expect(headers["matter-signature"]).toBe(`t=${String(timestamp)},v1=${signWebhookPayload(signingSecret, timestamp, body)}`)
      expect(headers["matter-signature"]).not.toBe(signWebhookPayload(`${signingSecret}x`, timestamp, body))
    }
    expect(types).toEqual(["channel/message", "handoff/queued"])
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries).toHaveLength(2)
    expect(deliveries.every(d => d.status === "delivered" && d.attemptCount === 1 && d.deliveredAt === now() && d.subscriptionId === webhook.id)).toBe(true)
    expect(JSON.stringify(deliveries)).not.toContain(signingSecret)
    const wakeups = db.read(tx => tx.outbox.since(0, 200)).filter(e => e.type === "channel/webhook-delivery")
    expect(wakeups.map(e => e.payload)).toEqual([
      expect.objectContaining({ channelId, status: "delivered", attemptCount: 1, lastHttpStatus: 204 }),
      expect.objectContaining({ channelId, status: "delivered", attemptCount: 1, lastHttpStatus: 204 }),
    ])
    expect(JSON.stringify(wakeups)).not.toContain(signingSecret)
    expect(JSON.stringify(wakeups)).not.toContain("SENSITIVE-BODY-NOT-FOR-WEBHOOK")
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0 })
    db.close()
  })

  it("retries transient HTTP failures with exponential backoff, dead-letters exhausted or non-retryable responses, and resets a new subscription cursor", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/retry", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "m1", channelId, bodyMd: "first body" })
    const calls: RequestInit[] = []
    let responseIndex = 0
    const statuses = [503, 503, 503, 400]
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {})
      const status = statuses[responseIndex++] ?? 204
      return new Response(status >= 400 ? "failure" : null, { status })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, retryMaxMs: 150, timeoutMs: 1_000 })
    advance(1_000) // t=2000
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 0, retried: 1, dead: 0 })
    let delivery = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(delivery).toMatchObject({ subscriptionId: webhook.id, eventType: "channel/message", status: "pending", attemptCount: 1, lastHttpStatus: 503, lastError: "http_503", nextAttemptAt: 2_100 })
    expect(calls[0]?.headers).toMatchObject({ "matter-delivery-attempt": "1" })
    advance(99)
    expect(await dispatcher.tick(now())).toMatchObject({ retried: 0, dead: 0 })
    expect(calls).toHaveLength(1)
    advance(1) // 2100
    expect(await dispatcher.tick(now())).toMatchObject({ retried: 1, dead: 0 })
    delivery = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(delivery).toMatchObject({ status: "pending", attemptCount: 2, nextAttemptAt: 2_250 })
    expect(calls[1]?.headers).toMatchObject({ "matter-delivery-attempt": "2" })
    advance(200) // 2300, third attempt hits maxAttempts
    expect(await dispatcher.tick(now())).toMatchObject({ retried: 0, dead: 1 })
    delivery = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(delivery).toMatchObject({ status: "dead", attemptCount: 3, lastHttpStatus: 503, lastError: "http_503" })
    expect(delivery).not.toHaveProperty("deliveredAt")
    // A terminal dead letter auto-disables the subscription; the owner must explicitly re-enable it before new work/replay.
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ id: webhook.id, enabled: false })
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ id: webhook.id, enabled: true })
    // New event after cursor; 400 is a permanent dead letter with no retry and disables the subscription again.
    channel.postMessage(OWNER, { requestId: "m2", channelId, bodyMd: "second body" })
    advance(100)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 0, retried: 0, dead: 1 })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries.map(d => [d.eventSeq, d.status, d.attemptCount, d.lastHttpStatus])).toEqual([[deliveries[0]!.eventSeq, "dead", 3, 503], [deliveries[1]!.eventSeq, "dead", 1, 400]])
    const deadId = deliveries[0]!.id
    expectCode(() => channel.replayWebhookDelivery(WORKER, channelId, deadId), "channel/forbidden")
    const replayed = channel.replayWebhookDelivery(OWNER, channelId, deadId)
    expect(replayed).toMatchObject({ id: deadId, subscriptionId: webhook.id, status: "pending", attemptCount: 0, nextAttemptAt: now(), eventType: "channel/message", replayCount: 1, lastReplayedAt: now() })
    expect(replayed).not.toHaveProperty("lastError")
    expect(db.read(tx => tx.outbox.since(0, 200)).filter(e => e.type === "channel/webhook-delivery").at(-1)?.payload).toMatchObject({ channelId, deliveryId: deadId, status: "pending", attemptCount: 0, replayCount: 1, lastReplayedAt: now() })
    expect(replayed).not.toHaveProperty("lastHttpStatus")
    expect(replayed).not.toHaveProperty("deliveredAt")
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, deadId), "webhook/invalid-state")
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, "missing-delivery"), "webhook/not-found")
    advance(100)
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 1, dead: 0 })
    expect(channel.listWebhookDeliveries(OWNER, channelId).find(d => d.id === deadId)).toMatchObject({ status: "delivered", attemptCount: 1, lastHttpStatus: 204 })
    expect(channel.listWebhookDeliveries(OWNER, channelId).filter(d => d.status === "dead")).toHaveLength(1)
    expect(channel.listWebhookDeliveries(OWNER, channelId).find(d => d.id === deadId)).toMatchObject({ status: "delivered", replayCount: 1, lastReplayedAt: replayed.lastReplayedAt })
    expect(db.read(tx => tx.outbox.since(0, 200)).filter(e => e.type === "channel/webhook-delivery" && (e.payload as { deliveryId?: string }).deliveryId === deadId).at(-1)?.payload).toMatchObject({ status: "delivered", attemptCount: 1, replayCount: 1, lastReplayedAt: replayed.lastReplayedAt })
    // A later subscription starts at the current outbox head and does not receive old messages.
    const later = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/later", events: ["channel/message"] })
    expect(db.read(tx => tx.channelWebhooks.getSubscription(later.webhook.id)?.startSeq)).toBe(db.read(tx => tx.outbox.head()))
    expect(later.signingSecret).not.toBe(signingSecret)
    db.close()
  })

  it("persists manual replay accounting and enforces per-delivery cooldown and lifetime replay cap", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/always-400", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "throttle-message-1", channelId, bodyMd: "first delivery body" })
    let calls = 0
    const fakeFetch = (async () => { calls += 1; return new Response("bad request", { status: 400 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
    const throttled = (fn: () => unknown): ChannelError => {
      try { fn(); throw new Error("expected replay throttle") } catch (error) {
        expect(error).toBeInstanceOf(ChannelError)
        expect((error as ChannelError).code).toBe("webhook/replay-throttled")
        return error as ChannelError
      }
    }
    const deliveryOf = (id: string) => channel.listWebhookDeliveries(OWNER, channelId).find(delivery => delivery.id === id)!
    expect(WEBHOOK_MAX_REPLAYS).toBe(3)
    expect(WEBHOOK_REPLAY_COOLDOWN_MS).toBe(60_000)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1 })
    const deadId = `${webhook.id}:${String(channel.listWebhookDeliveries(OWNER, channelId)[0]!.eventSeq)}`
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", attemptCount: 1, lastHttpStatus: 400, lastError: "http_400", replayCount: 0 })
    expect(deliveryOf(deadId)).not.toHaveProperty("lastReplayedAt")
    expect(calls).toBe(1)
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })

    // Replay 1: allowed immediately because the delivery has never been replayed; persisted accounting survives redelivery state.
    const firstAt = now()
    const first = channel.replayWebhookDelivery(OWNER, channelId, deadId)
    expect(first).toMatchObject({ id: deadId, status: "pending", attemptCount: 0, replayCount: 1, lastReplayedAt: firstAt })
    expect(first).not.toHaveProperty("deliveredAt")
    expect(first).not.toHaveProperty("lastError")
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 0, retried: 0, dead: 1 })
    expect(calls).toBe(2)
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 1, lastReplayedAt: firstAt, lastError: "http_400" })
    expect(db.read(tx => tx.outbox.since(0, 200)).filter(e => e.type === "channel/webhook-delivery").at(-1)?.payload).toMatchObject({ deliveryId: deadId, status: "dead", attemptCount: 1, replayCount: 1, lastReplayedAt: firstAt })

    // Same-dead-letter replay is refused throughout the cooldown with no mutation and no wakeup event after the owner re-enables the auto-disabled subscription.
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    const headBeforeThrottle = db.read(tx => tx.outbox.head())
    const cooling = throttled(() => channel.replayWebhookDelivery(OWNER, channelId, deadId))
    expect(cooling.message).toMatch(/cooling down; retry after \d+ms/)
    expect(cooling.message).toContain("retry after 60000ms")
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 1, lastReplayedAt: firstAt })
    expect(db.read(tx => tx.outbox.head())).toBe(headBeforeThrottle)
    advance(WEBHOOK_REPLAY_COOLDOWN_MS - 1)
    expect(throttled(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).message).toContain("retry after 1ms")
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", replayCount: 1, lastReplayedAt: firstAt })
    expect(db.read(tx => tx.outbox.head())).toBe(headBeforeThrottle)

    // Replay 2 at the exact cooldown boundary; failing again starts another cooldown while retaining prior accounting.
    advance(1)
    const secondAt = now()
    expect(secondAt - firstAt).toBe(WEBHOOK_REPLAY_COOLDOWN_MS)
    expect(channel.replayWebhookDelivery(OWNER, channelId, deadId)).toMatchObject({ status: "pending", attemptCount: 0, replayCount: 2, lastReplayedAt: secondAt })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    expect(calls).toBe(3)
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 2, lastReplayedAt: secondAt })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    expect(throttled(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).message).toContain("retry after 60000ms")
    advance(WEBHOOK_REPLAY_COOLDOWN_MS)
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 0, retried: 0, dead: 0 })
    expect(calls).toBe(3)

    // Replay 3 consumes the lifetime cap, even after the delivery becomes dead again.
    const thirdAt = now()
    expect(channel.replayWebhookDelivery(OWNER, channelId, deadId)).toMatchObject({ status: "pending", attemptCount: 0, replayCount: 3, lastReplayedAt: thirdAt })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    expect(calls).toBe(4)
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    const headBeforeCap = db.read(tx => tx.outbox.head())
    const capped = throttled(() => channel.replayWebhookDelivery(OWNER, channelId, deadId))
    expect(capped.message).toContain("manual replay limit (3)")
    expect(capped.message).not.toContain("cooling down")
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 3, lastReplayedAt: thirdAt })
    expect(db.read(tx => tx.outbox.head())).toBe(headBeforeCap)
    advance(WEBHOOK_REPLAY_COOLDOWN_MS * 24)
    expect(throttled(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).message).toContain("manual replay limit (3)")
    expect(calls).toBe(4)

    // Cooldown/cap are per delivery: a new dead letter is immediately eligible, and non-dead deliveries keep invalid-state semantics.
    channel.postMessage(OWNER, { requestId: "throttle-message-2", channelId, bodyMd: "second delivery body" })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1 })
    const secondDead = channel.listWebhookDeliveries(OWNER, channelId).find(delivery => delivery.id !== deadId)!
    expect(secondDead).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 0, subscriptionId: webhook.id })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    expect(channel.replayWebhookDelivery(OWNER, channelId, secondDead.id)).toMatchObject({ status: "pending", replayCount: 1, lastReplayedAt: now() })
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, secondDead.id), "webhook/invalid-state")
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    expect(calls).toBe(6)
    expect(deliveryOf(deadId)).toMatchObject({ status: "dead", replayCount: 3, lastReplayedAt: thirdAt })
    expect(deliveryOf(secondDead.id)).toMatchObject({ status: "dead", replayCount: 1, lastReplayedAt: now() })
    db.close()
  })

  it("rotates only the signing secret for an existing subscription, returns it once, and preserves delivery/replay history", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook, signingSecret: oldSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/rotate", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "rotate-message-1", channelId, bodyMd: "SENSITIVE-ROTATION-BODY-1" })
    let responseStatus = 400
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response(null, { status: responseStatus }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1 })
    const dead = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(dead).toMatchObject({ status: "dead", attemptCount: 1, replayCount: 0 })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    const replayed = channel.replayWebhookDelivery(OWNER, channelId, dead.id)
    expect(replayed).toMatchObject({ replayCount: 1, lastReplayedAt: now() })
    responseStatus = 204
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 1, dead: 0 })
    const historyBefore = channel.listWebhookDeliveries(OWNER, channelId)
    expect(historyBefore[0]).toMatchObject({ status: "delivered", attemptCount: 1, replayCount: 1, lastReplayedAt: replayed.lastReplayedAt })
    const startSeqBefore = db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.startSeq)
    const scannedBefore = db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.lastScannedSeq)
    const headBeforeRotation = db.read(tx => tx.outbox.head())
    advance(1)
    expectCode(() => channel.rotateWebhookSecret(WORKER, channelId, webhook.id), "channel/forbidden")
    expectCode(() => channel.rotateWebhookSecret(OWNER, channelId, "missing-webhook"), "webhook/not-found")
    const rotated = channel.rotateWebhookSecret(OWNER, channelId, webhook.id)
    expect(rotated.webhook).toMatchObject({ id: webhook.id, workspaceId: "WS-1", channelId, url: webhook.url, events: ["channel/message"], enabled: true, createdBy: OWNER.memberId, updatedAt: now() })
    expect(rotated.webhook).not.toHaveProperty("secret")
    expect(rotated.webhook).not.toHaveProperty("signingSecret")
    expect(rotated.signingSecret).toMatch(/^whsec_[A-Za-z0-9_-]+$/)
    expect(rotated.signingSecret).not.toBe(oldSecret)
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.secret)).toBe(rotated.signingSecret)
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.startSeq)).toBe(startSeqBefore)
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.lastScannedSeq)).toBe(scannedBefore)
    expect(db.read(tx => tx.outbox.head())).toBe(headBeforeRotation)
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toEqual(historyBefore)
    expect(JSON.stringify(channel.listWebhooks(OWNER, channelId))).not.toContain(rotated.signingSecret)
    expect(JSON.stringify(channel.listWebhookDeliveries(OWNER, channelId))).not.toContain(rotated.signingSecret)

    // A new event after rotation is signed only with the replacement; the previous secret no longer authenticates it.
    channel.postMessage(OWNER, { requestId: "rotate-message-2", channelId, bodyMd: "SENSITIVE-ROTATION-BODY-2" })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1 })
    expect(calls).toHaveLength(3)
    const rotatedInit = calls[2]!
    const headers = rotatedInit.headers as Record<string, string>
    const rawBody = String(rotatedInit.body)
    const timestamp = Number(headers["matter-timestamp"])
    expect(headers["matter-signature"]).toBe(`t=${String(timestamp)},v1=${signWebhookPayload(rotated.signingSecret, timestamp, rawBody)}`)
    expect(headers["matter-signature"]).not.toBe(`t=${String(timestamp)},v1=${signWebhookPayload(oldSecret, timestamp, rawBody)}`)
    expect(JSON.stringify(rotatedInit)).not.toContain(rotated.signingSecret)
    expect(rawBody).not.toContain("SENSITIVE-ROTATION-BODY-2")
    expect(rawBody).not.toContain(rotated.signingSecret)
    const historyAfter = channel.listWebhookDeliveries(OWNER, channelId)
    expect(historyAfter).toHaveLength(2)
    expect(historyAfter[0]).toEqual(historyBefore[0])
    expect(historyAfter[1]).toMatchObject({ eventType: "channel/message", status: "delivered", attemptCount: 1, lastHttpStatus: 204 })
    expectCode(() => channel.rotateWebhookSecret(OWNER, "CHN-404", webhook.id), "channel/not-found")
    db.close()
  })

  it("auto-disables a subscription on terminal dead delivery, blocks scan/replay until explicit owner re-enable, and fails closed again", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/always-400", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "disable-message-1", channelId, bodyMd: "SENSITIVE-DISABLE-BODY-1" })
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response("bad request", { status: 400 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
    advance(10)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0 })
    const first = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(first).toMatchObject({ eventType: "channel/message", status: "dead", attemptCount: 1, lastHttpStatus: 400, lastError: "http_400" })
    expect(channel.listWebhooks(OWNER, channelId)).toEqual([{ ...webhook, enabled: false, consecutiveFailures: 1, updatedAt: now() }])
    const disabledWakeup = db.read(tx => tx.outbox.since(0, 200)).filter(event => event.type === "channel/webhook-disabled")
    expect(disabledWakeup).toHaveLength(1)
    expect(disabledWakeup[0]?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: false, reason: "dead_delivery", deliveryId: first.id, eventType: "channel/message", attemptCount: 1, lastHttpStatus: 400, lastError: "http_400" })
    expect(JSON.stringify(disabledWakeup)).not.toContain(signingSecret)
    expect(JSON.stringify(disabledWakeup)).not.toContain("SENSITIVE-DISABLE-BODY-1")

    // No scanning, dispatch, or manual replay while the circuit is open; queued business events remain in outbox, not new deliveries.
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, first.id), "webhook/invalid-state")
    channel.postMessage(OWNER, { requestId: "disable-message-2", channelId, bodyMd: "SENSITIVE-DISABLE-BODY-2" })
    expect(await dispatcher.tick(now())).toMatchObject({ scanned: 0, enqueued: 0, delivered: 0, dead: 0, retried: 0 })
    expect(calls).toHaveLength(1)
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toHaveLength(1)

    expectCode(() => channel.setWebhookEnabled(WORKER, channelId, webhook.id, true), "channel/forbidden")
    expectCode(() => channel.setWebhookEnabled(OWNER, channelId, "missing-webhook", true), "webhook/not-found")
    expectCode(() => channel.setWebhookEnabled(OWNER, channelId, webhook.id, "true" as never), "channel/invalid-request")
    advance(1)
    const enabledView = channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)
    expect(enabledView).toMatchObject({ id: webhook.id, enabled: true, consecutiveFailures: 0, updatedAt: now() })
    expect(enabledView).not.toHaveProperty("secret")
    const enabledWakeup = db.read(tx => tx.outbox.since(0, 200)).filter(event => event.type === "channel/webhook-enabled")
    expect(enabledWakeup).toHaveLength(1)
    expect(enabledWakeup[0]?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: true, reason: "manual", by: OWNER.memberId })
    expect(JSON.stringify(enabledWakeup)).not.toContain(signingSecret)
    const headAfterEnable = db.read(tx => tx.outbox.head())
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true, updatedAt: now() })
    expect(db.read(tx => tx.outbox.head())).toBe(headAfterEnable)

    // Re-enabled cursor skips internal webhook-* telemetry but picks up the business event that arrived while disabled.
    advance(10)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0 })
    expect(calls).toHaveLength(2)
    const all = channel.listWebhookDeliveries(OWNER, channelId)
    expect(all).toHaveLength(2)
    expect(all[1]).toMatchObject({ eventType: "channel/message", status: "dead", attemptCount: 1, lastHttpStatus: 400 })
    expect(channel.listWebhooks(OWNER, channelId)).toEqual([{ ...webhook, enabled: false, consecutiveFailures: 1, updatedAt: now() }])
    expect(db.read(tx => tx.outbox.since(0, 200)).filter(event => event.type === "channel/webhook-disabled")).toHaveLength(2)
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, all[1]!.id), "webhook/invalid-state")
    db.close()
  })

  it("honors a per-channel terminal-failure threshold, resets the streak on delivery, and disables only at the configured streak", async () => {
    const { db, channel, channelId, now, advance } = setup()
    expectCode(() => channel.createChannel(OWNER, { requestId: "bad-threshold", name: "bad threshold", policy: { webhookFailureThreshold: 0 } }), "channel/invalid-request")
    expectCode(() => channel.createChannel(OWNER, { requestId: "bad-threshold-fraction", name: "bad threshold fraction", policy: { webhookFailureThreshold: 1.5 } }), "channel/invalid-request")
    const scoped = channel.createChannel(OWNER, { requestId: "threshold-three", name: "threshold three", policy: { webhookFailureThreshold: 3 } })
    expect(JSON.parse(scoped.policyJson)).toMatchObject({ webhookFailureThreshold: 3 })
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId: scoped.id, url: "https://receiver.example/flaky", events: ["channel/message"] })
    expect(webhook.consecutiveFailures).toBe(0)
    const statuses = [400, 204, 400, 400, 400]
    let calls = 0
    const fakeFetch = (async () => { const status = statuses[calls++] ?? 400; return new Response(null, { status }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
    const view = () => channel.listWebhooks(OWNER, scoped.id)[0]!
    // Threshold 3: first dead increments, delivered resets, next three consecutive dead terminate service.
    channel.postMessage(OWNER, { requestId: "threshold-message-1", channelId: scoped.id, bodyMd: "SENSITIVE-THRESHOLD-BODY-1" })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1 })
    expect(view()).toMatchObject({ id: webhook.id, enabled: true, consecutiveFailures: 1 })
    expect(channel.listWebhookDeliveries(OWNER, scoped.id)[0]).toMatchObject({ status: "dead", attemptCount: 1, lastHttpStatus: 400 })
    channel.postMessage(OWNER, { requestId: "threshold-message-2", channelId: scoped.id, bodyMd: "SENSITIVE-THRESHOLD-BODY-2" })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1, dead: 0 })
    expect(view()).toMatchObject({ enabled: true, consecutiveFailures: 0 })
    expect(channel.listWebhookDeliveries(OWNER, scoped.id)[1]).toMatchObject({ status: "delivered", attemptCount: 1, lastHttpStatus: 204 })
    expect(db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/webhook-disabled")).toHaveLength(0)
    advance(10)
    for (let streak = 1; streak <= 3; streak += 1) {
      channel.postMessage(OWNER, { requestId: `threshold-dead-${String(streak)}`, channelId: scoped.id, bodyMd: `SENSITIVE-THRESHOLD-DEAD-${String(streak)}` })
      expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0 })
      expect(view()).toMatchObject({ enabled: streak < 3, consecutiveFailures: streak, updatedAt: now() })
    }
    expect(calls).toBe(5)
    const disabledWakeups = db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/webhook-disabled")
    expect(disabledWakeups).toHaveLength(1)
    expect(disabledWakeups[0]?.payload).toMatchObject({ channelId: scoped.id, webhookId: webhook.id, enabled: false, reason: "dead_delivery", consecutiveFailures: 3, threshold: 3, deliveryId: channel.listWebhookDeliveries(OWNER, scoped.id).at(-1)?.id, lastHttpStatus: 400, lastError: "http_400" })
    expect(JSON.stringify(disabledWakeups)).not.toContain(signingSecret)
    expect(JSON.stringify(disabledWakeups)).not.toContain("SENSITIVE-THRESHOLD")
    // Disabled at threshold: a new business event is not scanned/sent until explicit owner enable resets the streak.
    channel.postMessage(OWNER, { requestId: "threshold-while-disabled", channelId: scoped.id, bodyMd: "SENSITIVE-THRESHOLD-DISABLED" })
    expect(await dispatcher.tick(now())).toMatchObject({ scanned: 0, enqueued: 0, delivered: 0, dead: 0 })
    expect(calls).toBe(5)
    expect(channel.listWebhookDeliveries(OWNER, scoped.id)).toHaveLength(5)
    expect(channel.setWebhookEnabled(OWNER, scoped.id, webhook.id, true)).toMatchObject({ enabled: true, consecutiveFailures: 0, updatedAt: now() })
    db.close()
  })

  it("updates webhook governance policy at runtime and applies custom replay cooldown/cap without resetting replay accounting", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/custom-policy", events: ["channel/message"] })
    expectCode(() => channel.updatePolicy(WORKER, { channelId, policy: { webhookReplayCooldownMs: 0 } }), "channel/forbidden")
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { unknownPolicy: 1 } as never }), "channel/invalid-request")
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { webhookReplayCooldownMs: -1 } }), "channel/invalid-request")
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { webhookMaxReplays: 1.5 } }), "channel/invalid-request")
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { leaseMs: null } }), "channel/invalid-request")
    const updated = channel.updatePolicy(OWNER, { channelId, policy: { webhookReplayCooldownMs: 1000, webhookMaxReplays: 2 } })
    expect(JSON.parse(updated.policyJson)).toMatchObject({ webhookReplayCooldownMs: 1000, webhookMaxReplays: 2, webhookFailureThreshold: 1, leaseMs: 600_000 })
    expect(channel.updatePolicy(OWNER, { channelId, policy: {} })).toEqual(updated)
    const policyWakeups = db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/policy-updated")
    expect(policyWakeups).toHaveLength(1)
    expect(policyWakeups[0]?.payload).toEqual({ channelId, changedFields: ["webhookMaxReplays", "webhookReplayCooldownMs"] })

    channel.postMessage(OWNER, { requestId: "custom-policy-message", channelId, bodyMd: "custom policy body" })
    let calls = 0
    const fakeFetch = (async () => { calls += 1; return new Response(null, { status: 400 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
    const reenable = () => expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true, consecutiveFailures: 0 })
    const delivery = () => channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1 })
    const deadId = delivery().id
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    reenable()
    const firstAt = now(); const first = channel.replayWebhookDelivery(OWNER, channelId, deadId)
    expect(first).toMatchObject({ replayCount: 1, lastReplayedAt: firstAt })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    reenable()
    let early: unknown
    try { channel.replayWebhookDelivery(OWNER, channelId, deadId); throw new Error("expected replay throttle") } catch (error) { early = error }
    expect(early).toMatchObject({ code: "webhook/replay-throttled" }); expect((early as ChannelError).message).toContain("retry after 1000ms")
    advance(999)
    expect(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).toThrowError(/retry after 1ms/)
    advance(1)
    const secondAt = now(); expect(channel.replayWebhookDelivery(OWNER, channelId, deadId)).toMatchObject({ replayCount: 2, lastReplayedAt: secondAt })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    reenable()
    expect(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).toThrowError(/manual replay limit \(2\)/)
    expect(delivery()).toMatchObject({ status: "dead", replayCount: 2, lastReplayedAt: secondAt })
    expect(calls).toBe(3)

    // Zero values are valid policy overrides: no cooldown and no manual replays.
    const zero = channel.updatePolicy(OWNER, { channelId, policy: { webhookReplayCooldownMs: 0, webhookMaxReplays: 0 } })
    expect(JSON.parse(zero.policyJson)).toMatchObject({ webhookReplayCooldownMs: 0, webhookMaxReplays: 0 })
    expect(() => channel.replayWebhookDelivery(OWNER, channelId, deadId)).toThrowError(/manual replay limit \(0\)/)
    // Clearing optional fields falls back to documented defaults.
    const cleared = channel.updatePolicy(OWNER, { channelId, policy: { webhookReplayCooldownMs: null, webhookMaxReplays: null } })
    expect(JSON.parse(cleared.policyJson)).toMatchObject({ webhookReplayCooldownMs: WEBHOOK_REPLAY_COOLDOWN_MS, webhookMaxReplays: WEBHOOK_MAX_REPLAYS })
    db.close()
  })

  it("auto-probes a disabled subscription on its policy interval, signs the probe, keeps it disabled on failed probe, and re-enables only after a 2xx", async () => {
    const { db, channel, channelId, now, advance } = setup()
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: -1 } }), "channel/invalid-request")
    expect(JSON.parse(channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1000 } }).policyJson)).toMatchObject({ webhookFailureThreshold: 1, webhookProbeIntervalMs: 1000 })
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/probe", events: ["channel/message"] })
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    expect(channel.listWebhooks(OWNER, channelId)[0]).not.toHaveProperty("nextProbeAt")
    channel.postMessage(OWNER, { requestId: "probe-business-1", channelId, bodyMd: "SENSITIVE-PROBE-BUSINESS" })
    const statuses = [400, 503, 400, 204, 204]
    const requests: { url: string; init: RequestInit; body: Record<string, any>; signatureValid: boolean }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      const headers = init?.headers as Record<string, string>
      const timestamp = Number(headers["matter-timestamp"])
      const expected = `t=${String(timestamp)},v1=${signWebhookPayload(signingSecret, timestamp, String(init?.body))}`
      requests.push({ url: String(input), init: init ?? {}, body, signatureValid: headers["matter-signature"] === expected })
      return new Response(null, { status: statuses[requests.length - 1] ?? 500 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, random: () => 0.5, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    const view = () => channel.listWebhooks(OWNER, channelId)[0]!
    const firstAt = now()
    expect(await dispatcher.tick(firstAt)).toMatchObject({ enqueued: 1, dead: 1, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    expect(view()).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: firstAt + 1000 })
    const attempted = channel.listWebhookDeliveries(OWNER, channelId)
    expect(attempted).toHaveLength(1)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ url: webhook.url, body: { type: "channel/message" }, signatureValid: true })

    // Probe is not due before the interval; a failed TLS/HTTP probe increments its own streak and schedules the next attempt without changing business deliveries or enabling.
    expect(await dispatcher.tick(firstAt)).toMatchObject({ probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    advance(999)
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 0 })
    advance(1)
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 1, probesSucceeded: 0, probesFailed: 1 })
    expect(requests).toHaveLength(2)
    const probe1 = requests[1]!
    expect(probe1.url).toBe(webhook.url)
    expect(probe1.init.method).toBe("POST")
    expect(probe1.signatureValid).toBe(true)
    expect(probe1.init.headers).toMatchObject({ "matter-event-type": "webhook/probe", "matter-delivery-attempt": "1" })
    expect(probe1.body).toMatchObject({ id: `probe:${webhook.id}:${String(now())}:1`, type: "webhook/probe", channelId, createdAt: now(), data: { probe: true, attempt: 1 } })
    expect(JSON.stringify(probe1.body)).not.toContain("SENSITIVE-PROBE-BUSINESS")
    expect(JSON.stringify(probe1.body)).not.toContain(signingSecret)
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, probeFailures: 1, nextProbeAt: now() + 1000 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toEqual(attempted)
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    // Manually disabling is not auto-probed (nextProbeAt stays absent even when interval is configured).
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, false)).toMatchObject({ enabled: false, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    expect(await dispatcher.tick(now() + 5000)).toMatchObject({ probesAttempted: 0 })
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })

    const failedProbeWakeups = db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/webhook-probe-failed")
    expect(failedProbeWakeups).toHaveLength(1)
    expect(failedProbeWakeups[0]?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: false, probeAttempt: 1, probeFailures: 1, reason: "probe_failed", nominalDelayMs: 1000, jitterMs: 0, delayMs: 1000, capped: false, lastHttpStatus: 503, lastError: "http_503", nextProbeAt: 3000 })
    expect(JSON.stringify(failedProbeWakeups)).not.toContain(signingSecret)
    const alertsBeforeRecovery = channel.listWebhookAlerts(WORKER, channelId)
    expect(alertsBeforeRecovery.map(alert => [alert.kind, alert.webhookId, alert.at])).toEqual([["probe_failed", webhook.id, 2000], ["auto_disabled", webhook.id, firstAt]])
    expect(alertsBeforeRecovery[0]).toMatchObject({ probeAttempt: 1, probeFailures: 1, nominalDelayMs: 1000, jitterMs: 0, delayMs: 1000, capped: false, nextProbeAt: 3000, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" })
    expect(alertsBeforeRecovery[1]).toMatchObject({ deliveryId: attempted[0]?.id, eventType: "channel/message", attemptCount: 1, consecutiveFailures: 1, threshold: 1, nextProbeAt: firstAt + 1000, lastHttpStatus: 400, lastError: "http_400", reason: "dead_delivery" })

    // Re-arm by another real terminal dead, fail no more probes; the next due 2xx automatically re-enables and the next business event is delivered normally.
    channel.postMessage(OWNER, { requestId: "probe-business-2", channelId, bodyMd: "SENSITIVE-PROBE-BUSINESS-2" })
    advance(1)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0, probesAttempted: 0 })
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: now() + 1000 })
    advance(1000)
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 1, probesSucceeded: 1, probesFailed: 0 })
    expect(requests).toHaveLength(4)
    const probe2 = requests[3]!
    expect(probe2.signatureValid).toBe(true)
    expect(probe2.init.headers).toMatchObject({ "matter-event-type": "webhook/probe", "matter-delivery-attempt": "1" })
    expect(probe2.body).toMatchObject({ type: "webhook/probe", data: { probe: true, attempt: 1 } })
    expect(view()).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0, updatedAt: now() })
    expect(view()).not.toHaveProperty("nextProbeAt")
    const recovered = db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/webhook-enabled")
    expect(recovered.at(-1)?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: true, consecutiveFailures: 0, probeFailures: 0, probeAttempt: 1, reason: "probe_succeeded" })
    expect(JSON.stringify(recovered)).not.toContain(signingSecret)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0 })
    channel.postMessage(OWNER, { requestId: "probe-business-3", channelId, bodyMd: "after probe recovery" })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1, dead: 0, probesAttempted: 0 })
    expect(requests).toHaveLength(5)
    expect(requests[4]?.body.type).toBe("channel/message")
    expect(requests[4]?.signatureValid).toBe(true)
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries.map(d => [d.status, d.attemptCount, d.lastHttpStatus])).toEqual([["dead", 1, 400], ["dead", 1, 400], ["delivered", 1, 204]])
    expect(view()).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    const alertsAfterRecovery = channel.listWebhookAlerts(OWNER, channelId)
    expect(alertsAfterRecovery[0]).toMatchObject({ kind: "probe_recovered", webhookId: webhook.id, probeAttempt: 1, failedProbes: 0, lastHttpStatus: 204, reason: "probe_succeeded" })
    expect(alertsAfterRecovery.map(alert => alert.kind)).toEqual(["probe_recovered", "auto_disabled", "probe_failed", "auto_disabled"])
    // Manual disable/enable and ordinary business deliveries add no automatic recovery alerts.
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, false)).toMatchObject({ enabled: false })
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    expect(channel.listWebhookAlerts(OWNER, channelId)).toEqual(alertsAfterRecovery)
    expect(JSON.stringify(alertsAfterRecovery)).not.toContain(signingSecret)
    expect(JSON.stringify(alertsAfterRecovery)).not.toContain("SENSITIVE-PROBE-BUSINESS")
    expect(JSON.stringify(alertsAfterRecovery)).not.toContain("webhook/probe")
    db.close()
  })

  it("exponentially backs off failed probes with symmetric jitter, caps every delay, and records bounded non-secret alert history", async () => {
    const { db, channel, channelId, now, advance } = setup()
    expect(WEBHOOK_PROBE_MAX_INTERVAL_MS).toBe(3_600_000)
    expect(WEBHOOK_PROBE_JITTER_PERCENT).toBe(20)
    expect(WEBHOOK_ALERT_HISTORY_LIMIT).toBe(200)
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/backoff", events: ["channel/message"] })
    const updated = channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 25 } })
    expect(JSON.parse(updated.policyJson)).toMatchObject({ webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 25 })
    channel.postMessage(OWNER, { requestId: "backoff-business", channelId, bodyMd: "BACKOFF-SENSITIVE-BODY" })
    const statuses = [400, 503, 503, 503, 503, 204]
    const calls: { readonly attempt: string | undefined; readonly type: string | undefined; readonly body: Record<string, unknown> }[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      calls.push({ attempt: headers["matter-delivery-attempt"], type: headers["matter-event-type"], body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return new Response(null, { status: statuses[calls.length - 1] ?? 500 })
    }) as typeof fetch
    // Deterministic samples exercise lower bound, positive jitter, zero offset and upper cap clipping. First failure nominal 1000 uses sample 0.
    const samples = [0, 0.999, 0.5, 0.999]
    let sampleIndex = 0
    const random = vi.fn(() => samples[sampleIndex++] ?? 0.5)
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, random, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    const view = () => channel.listWebhooks(OWNER, channelId)[0]!
    const firstAt = now()
    expect(await dispatcher.tick(firstAt)).toMatchObject({ enqueued: 1, dead: 1, probesAttempted: 0 })
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: firstAt + 1_000 })
    expect(channel.listWebhookAlerts(OWNER, channelId).map(alert => [alert.kind, alert.nextProbeAt])).toEqual([["auto_disabled", firstAt + 1_000]])
    expect(random).not.toHaveBeenCalled()

    advance(1_000)
    const t1 = now() // 2000: first failure nominal=base=1000, jitter range=250, random 0 => delay 750
    expect(await dispatcher.tick(t1)).toMatchObject({ probesAttempted: 1, probesFailed: 1, probesSucceeded: 0 })
    expect(view()).toMatchObject({ enabled: false, probeFailures: 1, nextProbeAt: t1 + 750 })
    expect(random).toHaveBeenCalledTimes(1)
    advance(750)
    const t2 = now() // 2750: second nominal=2000, range=500, random .999 => +499, delay 2499
    expect(t2).toBe(t1 + 750)
    expect(await dispatcher.tick(t2)).toMatchObject({ probesAttempted: 1, probesFailed: 1 })
    expect(view()).toMatchObject({ enabled: false, probeFailures: 2, nextProbeAt: t2 + 2_499 })
    advance(2_499)
    const t3 = now() // 5249: third nominal=4000, range=1000, random .5 => offset 0, delay 4000
    expect(t3).toBe(t2 + 2_499)
    expect(await dispatcher.tick(t3)).toMatchObject({ probesAttempted: 1, probesFailed: 1 })
    expect(view()).toMatchObject({ enabled: false, probeFailures: 3, nextProbeAt: t3 + 4_000 })
    advance(4_000)
    const t4 = now() // 9249: fourth nominal would be 8000 (=cap), positive jitter would exceed cap and is clipped back to 8000
    expect(t4).toBe(t3 + 4_000)
    expect(await dispatcher.tick(t4)).toMatchObject({ probesAttempted: 1, probesFailed: 1 })
    expect(view()).toMatchObject({ enabled: false, probeFailures: 4, nextProbeAt: t4 + 8_000 })
    expect(random).toHaveBeenCalledTimes(4)
    advance(8_000)
    const t5 = now() // 17249: fifth signed probe returns 204, resets failures and re-enables
    expect(t5).toBe(t4 + 8_000)
    expect(await dispatcher.tick(t5)).toMatchObject({ probesAttempted: 1, probesSucceeded: 1, probesFailed: 0 })
    expect(view()).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0, updatedAt: t5 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    // Actual probe attempt header increases only after each definitive failure; first probe attempt is 1, subsequent probes 2..5.
    expect(calls.map(call => call.type)).toEqual(["channel/message", "webhook/probe", "webhook/probe", "webhook/probe", "webhook/probe", "webhook/probe"])
    expect(calls.filter(call => call.type === "webhook/probe").map(call => call.attempt)).toEqual(["1", "2", "3", "4", "5"])

    const alerts = channel.listWebhookAlerts(OWNER, channelId)
    expect(alerts).toHaveLength(6)
    expect(alerts.map(alert => [alert.kind, alert.at])).toEqual([["probe_recovered", t5], ["probe_failed", t4], ["probe_failed", t3], ["probe_failed", t2], ["probe_failed", t1], ["auto_disabled", firstAt]])
    expect(alerts[0]).toMatchObject({ kind: "probe_recovered", webhookId: webhook.id, probeAttempt: 5, failedProbes: 4, lastHttpStatus: 204, reason: "probe_succeeded" })
    expect(alerts[1]).toMatchObject({ kind: "probe_failed", probeAttempt: 4, probeFailures: 4, nominalDelayMs: 8_000, jitterMs: 0, delayMs: 8_000, capped: true, nextProbeAt: t4 + 8_000, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" })
    expect(alerts[2]).toMatchObject({ kind: "probe_failed", probeAttempt: 3, probeFailures: 3, nominalDelayMs: 4_000, jitterMs: 0, delayMs: 4_000, capped: false, nextProbeAt: t3 + 4_000 })
    expect(alerts[3]).toMatchObject({ kind: "probe_failed", probeAttempt: 2, probeFailures: 2, nominalDelayMs: 2_000, jitterMs: 499, delayMs: 2_499, capped: false, nextProbeAt: t2 + 2_499 })
    expect(alerts[4]).toMatchObject({ kind: "probe_failed", probeAttempt: 1, probeFailures: 1, nominalDelayMs: 1_000, jitterMs: -250, delayMs: 750, capped: false, nextProbeAt: t1 + 750 })
    expect(alerts[5]).toMatchObject({ kind: "auto_disabled", webhookId: webhook.id, consecutiveFailures: 1, threshold: 1, lastHttpStatus: 400, lastError: "http_400", nextProbeAt: firstAt + 1_000, reason: "dead_delivery" })
    for (const alert of alerts) { expect(alert.delayMs === undefined || (alert.delayMs >= 0 && alert.delayMs <= 8_000)).toBe(true); expect(alert.probeFailures ?? 0).toBeLessThan(10) }
    const serialized = JSON.stringify(alerts)
    for (const secret of [signingSecret, "BACKOFF-SENSITIVE-BODY", "webhook/probe", "client_secret"]) expect(serialized).not.toContain(secret)
    // Wakeup telemetry mirrors only numeric backoff metadata and never emits alerts as business webhook events.
    const failedWakeups = db.read(tx => tx.outbox.since(0, 400)).filter(event => event.type === "channel/webhook-probe-failed").map(event => event.payload as Record<string, unknown>)
    expect(failedWakeups.map(event => [event["nominalDelayMs"], event["jitterMs"], event["delayMs"], event["capped"], event["nextProbeAt"]])).toEqual([
      [1_000, -250, 750, false, t1 + 750], [2_000, 499, 2_499, false, t2 + 2_499], [4_000, 0, 4_000, false, t3 + 4_000], [8_000, 0, 8_000, true, t4 + 8_000],
    ])
    expect(JSON.stringify(failedWakeups)).not.toContain(signingSecret)
    expect(JSON.stringify(failedWakeups)).not.toContain("BACKOFF-SENSITIVE-BODY")
    // Participant reads are bounded/limited; non-participants and invalid limits are refused.
    expect(channel.listWebhookAlerts(WORKER, channelId, { limit: 2 })).toEqual(alerts.slice(0, 2))
    expectCode(() => channel.listWebhookAlerts({ memberId: "USR-OUTSIDER", role: "member" }, channelId), "channel/forbidden")
    expectCode(() => channel.listWebhookAlerts(OWNER, channelId, { limit: 0 }), "channel/invalid-request")
    expectCode(() => channel.listWebhookAlerts(OWNER, channelId, { limit: 201 }), "channel/invalid-request")
    expectCode(() => channel.listWebhookAlerts(OWNER, channelId, { limit: 1.5 }), "channel/invalid-request")
    // Manual enable/disable are not dispatcher lifecycle alerts.
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, false)).toMatchObject({ enabled: false })
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    expect(channel.listWebhookAlerts(OWNER, channelId)).toEqual(alerts)
    // Removing the subscription removes only its alerts/deliveries.
    expect(channel.removeWebhook(OWNER, channelId, webhook.id)).toBe(true)
    expect(channel.listWebhookAlerts(OWNER, channelId)).toEqual([])
    db.close()
  })

  it("validates bounded probe backoff/jitter policy updates and restores dynamic defaults on null", () => {
    const { db, channel, channelId } = setup()
    const invalid = (policy: Record<string, unknown>): void => {
      expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: policy as never }), "channel/invalid-request")
      expect(JSON.parse(channel.listChannels(OWNER)[0]!.policyJson)).not.toHaveProperty("webhookProbeMaxIntervalMs")
    }
    expectCode(() => channel.createChannel(OWNER, { requestId: "bad-probe-max", name: "bad", policy: { webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 500 } }), "channel/invalid-request")
    expectCode(() => channel.createChannel(OWNER, { requestId: "bad-probe-jitter", name: "bad", policy: { webhookProbeJitterPercent: 101 } }), "channel/invalid-request")
    expectCode(() => channel.createChannel(OWNER, { requestId: "bad-probe-jitter-neg", name: "bad", policy: { webhookProbeJitterPercent: -1 } }), "channel/invalid-request")
    const initial = JSON.parse(channel.listChannels(OWNER)[0]!.policyJson)
    expect(initial).toMatchObject({ webhookProbeIntervalMs: 0, webhookProbeJitterPercent: 20 })
    expect(initial).not.toHaveProperty("webhookProbeMaxIntervalMs")
    const cases: readonly Record<string, unknown>[] = [
      { webhookProbeMaxIntervalMs: 0 }, { webhookProbeMaxIntervalMs: -1 }, { webhookProbeMaxIntervalMs: 1.5 },
      { webhookProbeJitterPercent: 101 }, { webhookProbeJitterPercent: -1 }, { webhookProbeJitterPercent: 1.5 },
      { webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 999 }, { webhookProbeIntervalMs: 0, webhookProbeMaxIntervalMs: 500, webhookProbeJitterPercent: 50, unknownProbeField: 1 },
    ]
    for (const policy of cases) invalid(policy)
    expect(JSON.parse(channel.listChannels(OWNER)[0]!.policyJson)).toEqual(initial)
    const bounded = channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 35 } })
    expect(JSON.parse(bounded.policyJson)).toMatchObject({ webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 35 })
    const wake = db.read(tx => tx.outbox.since(0, 300)).filter(event => event.type === "channel/policy-updated").at(-1)?.payload as { readonly changedFields?: readonly string[] }
    expect(wake.changedFields).toEqual(["webhookProbeIntervalMs", "webhookProbeJitterPercent", "webhookProbeMaxIntervalMs"])
    // Increase above existing explicit cap is rejected atomically; lowering to the cap boundary and zero jitter is allowed.
    expectCode(() => channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 8_001 } }), "channel/invalid-request")
    expect(JSON.parse(channel.listChannels(OWNER)[0]!.policyJson)).toMatchObject({ webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 35 })
    expect(JSON.parse(channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 8_000, webhookProbeJitterPercent: 0 } }).policyJson)).toMatchObject({ webhookProbeIntervalMs: 8_000, webhookProbeMaxIntervalMs: 8_000, webhookProbeJitterPercent: 0 })
    expect(JSON.parse(channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeJitterPercent: 100 } }).policyJson)).toMatchObject({ webhookProbeJitterPercent: 100 })
    // Clearing optional fields restores defaults: max is dynamic max(base, one hour), jitter is 20.
    const cleared = JSON.parse(channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeMaxIntervalMs: null, webhookProbeJitterPercent: null } }).policyJson)
    expect(cleared).not.toHaveProperty("webhookProbeMaxIntervalMs")
    expect(cleared).toMatchObject({ webhookProbeIntervalMs: 8_000, webhookProbeJitterPercent: 20 })
    const huge = JSON.parse(channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 7_200_000 } }).policyJson)
    expect(huge).toMatchObject({ webhookProbeIntervalMs: 7_200_000 })
    expect(webhookProbeBackoffPolicy(JSON.stringify(huge))).toEqual({ baseMs: 7_200_000, capMs: 7_200_000, jitterPercent: 20 })
    // Pure schedule is defensive and bounded even for invalid random samples / malformed policy.
    expect(webhookProbeBackoffPolicy("{bad")).toEqual({ baseMs: 0, capMs: 3_600_000, jitterPercent: 20 })
    expect(nextWebhookProbeFailureSchedule({ baseMs: 0, capMs: 3_600_000, jitterPercent: 20 }, 1, 10, 0.5)).toEqual({ probeFailures: 1, nominalDelayMs: 0, jitterMs: 0, delayMs: 0, capped: false })
    expect(nextWebhookProbeFailureSchedule({ baseMs: 1_000, capMs: 4_000, jitterPercent: 100 }, 60, 1_000, 999).delayMs).toBe(4_000)
    expect(nextWebhookProbeFailureSchedule({ baseMs: 1_000, capMs: 4_000, jitterPercent: 100 }, 1, 1_000, 0).delayMs).toBe(0)
    expect(nextWebhookProbeFailureSchedule({ baseMs: 1_000, capMs: 4_000, jitterPercent: 0 }, 1, 1_000, Number.NaN).delayMs).toBe(1_000)
    db.close()
  })

  it("prunes webhook alert history to the newest 200 rows per channel and removes only a deleted subscription's alerts", async () => {
    const { db, channel, channelId, now } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/retention", events: ["channel/message"] })
    const other = channel.createChannel(OWNER, { requestId: "other-alert-channel", name: "Other alerts" })
    for (let index = 0; index < 200; index += 1) {
      const id = `HIST-${String(index).padStart(3, "0")}`
      db.transaction(tx => tx.channelWebhooks.insertAlert({
        id, workspaceId: "WS-1", channelId, subscriptionId: "WHK-HISTORICAL", kind: "probe_failed", createdAt: 100 + index,
        payloadJson: JSON.stringify({ webhookId: "WHK-HISTORICAL", probeAttempt: index + 1, reason: "historical" }),
      }))
    }
    db.transaction(tx => tx.channelWebhooks.insertAlert({ id: "OTHER-ALERT", workspaceId: "WS-1", channelId: other.id, subscriptionId: "WHK-OTHER", kind: "auto_disabled", createdAt: 1, payloadJson: JSON.stringify({ webhookId: "WHK-OTHER", reason: "other_channel" }) }))
    expect(channel.listWebhookAlerts(OWNER, channelId)).toHaveLength(200)
    channel.postMessage(OWNER, { requestId: "retention-business", channelId, bodyMd: "retention" })
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: (async () => new Response(null, { status: 400 })) as typeof fetch, now, random: () => 0.5, maxAttempts: 3, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    const alerts = channel.listWebhookAlerts(OWNER, channelId)
    expect(alerts).toHaveLength(200)
    expect(alerts[0]).toMatchObject({ id: "WHA-1", kind: "auto_disabled", webhookId: webhook.id, at: now() })
    expect(alerts.at(-1)?.id).toBe("HIST-001")
    expect(alerts.some(alert => alert.id === "HIST-000")).toBe(false)
    expect(channel.listWebhookAlerts(OWNER, other.id).map(alert => alert.id)).toEqual(["OTHER-ALERT"])
    expect(db.read(tx => tx.channelWebhooks.listAlerts("WS-1", channelId, 500))).toHaveLength(200)
    expect(channel.removeWebhook(OWNER, channelId, webhook.id)).toBe(true)
    const remaining = channel.listWebhookAlerts(OWNER, channelId)
    expect(remaining).toHaveLength(199)
    expect(remaining.every(alert => alert.webhookId === "WHK-HISTORICAL")).toBe(true)
    expect(remaining[0]?.id).toBe("HIST-199")
    expect(remaining.at(-1)?.id).toBe("HIST-001")
    expect(channel.listWebhookAlerts(OWNER, other.id).map(alert => alert.id)).toEqual(["OTHER-ALERT"])
    db.close()
  })

  it("delivers signed alert notifications only to dedicated alert-purpose sinks, never forwards business telemetry or its own alerts, and records owner acknowledgement immutably", async () => {
    const { db, channel, channelId, now, advance } = setup()
    expectCode(() => channel.registerWebhook(OWNER, { channelId, url: "https://hooks.example/x", purpose: "email" as never }), "channel/invalid-request")
    expectCode(() => channel.registerWebhook(OWNER, { channelId, url: "https://hooks.example/x", purpose: "alerts", events: ["channel/message"] }), "channel/invalid-request")
    expectCode(() => channel.registerWebhook(OWNER, { channelId, url: "https://hooks.example/x", purpose: "alerts", events: ["*", "channel/message"] }), "channel/invalid-request")
    const business = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/business", events: ["*"] })
    const sink = channel.registerWebhook(OWNER, { channelId, url: "https://hooks.example/alerts", purpose: "alerts" })
    expect(business.webhook).toMatchObject({ id: "WHK-1", purpose: "business", events: ["*"] })
    expect(sink.webhook).toMatchObject({ id: "WHK-2", purpose: "alerts", events: ["*"] })
    expect(channel.listWebhooks(WORKER, channelId).map(hook => [hook.id, hook.purpose])).toEqual([["WHK-1", "business"], ["WHK-2", "alerts"]])
    expect(JSON.stringify(channel.listWebhooks(OWNER, channelId))).not.toContain(sink.signingSecret)
    channel.postMessage(OWNER, { requestId: "alert-sink-business", channelId, bodyMd: "ALERT-SINK-SENSITIVE-BODY" })
    const calls: { url: string; type: string | undefined; attempt: string | undefined; body: Record<string, any>; signatureValid: boolean }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input), headers = init?.headers as Record<string, string>, raw = String(init?.body), type = headers["matter-event-type"]
      let signatureValid = false
      if (type === "webhook/probe") signatureValid = headers["matter-signature"] === `t=${String(headers["matter-timestamp"])},v1=${signWebhookPayload(sink.signingSecret, Number(headers["matter-timestamp"]), raw)}`
      else if (url === sink.webhook.url) signatureValid = headers["matter-signature"] === `t=${String(headers["matter-timestamp"])},v1=${signWebhookPayload(sink.signingSecret, Number(headers["matter-timestamp"]), raw)}`
      else signatureValid = headers["matter-signature"] === `t=${String(headers["matter-timestamp"])},v1=${signWebhookPayload(business.signingSecret, Number(headers["matter-timestamp"]), raw)}`
      calls.push({ url, type, attempt: headers["matter-delivery-attempt"], body: JSON.parse(raw) as Record<string, any>, signatureValid })
      return new Response(null, { status: url === business.webhook.url ? 400 : 204 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0 })
    expect(calls.map(call => [call.url, call.type])).toEqual([["https://receiver.example/business", "channel/message"]])
    const disabledAlert = channel.listWebhookAlerts(OWNER, channelId)[0]!
    expect(disabledAlert).toMatchObject({ id: "WHA-1", kind: "auto_disabled", webhookId: "WHK-1", deliveryId: channel.listWebhookDeliveries(OWNER, channelId)[0]!.id, consecutiveFailures: 1 })
    expect(disabledAlert).not.toHaveProperty("acknowledgedAt")
    // The alert event is in outbox immediately, but only the alert sink receives it; signed business subscription never receives channel/webhook-* telemetry.
    const alertEvents = db.read(tx => tx.outbox.since(0, 400)).filter(event => event.type === "channel/webhook-alert")
    expect(alertEvents).toHaveLength(1)
    expect(alertEvents[0]?.payload).toMatchObject({ alertId: "WHA-1", channelId, webhookId: "WHK-1", kind: "auto_disabled", reason: "dead_delivery", at: now() })
    expect(JSON.stringify(alertEvents)).not.toContain("ALERT-SINK-SENSITIVE-BODY")
    expect(JSON.stringify(alertEvents)).not.toContain(sink.signingSecret)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1, dead: 0, retried: 0 })
    expect(calls).toHaveLength(2)
    const notification = calls[1]!
    expect(notification).toMatchObject({ url: "https://hooks.example/alerts", type: "channel/webhook-alert", attempt: "1", signatureValid: true })
    expect(notification.body).toMatchObject({ type: "channel/webhook-alert", channelId, data: { alertId: "WHA-1", webhookId: "WHK-1", kind: "auto_disabled", deliveryId: disabledAlert.deliveryId, reason: "dead_delivery", at: now() } })
    expect(JSON.stringify(notification.body)).not.toContain("ALERT-SINK-SENSITIVE-BODY")
    expect(JSON.stringify(notification.body)).not.toContain(sink.signingSecret)
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries).toHaveLength(2)
    expect(deliveries.find(item => item.subscriptionId === "WHK-1")).toMatchObject({ status: "dead", eventType: "channel/message", attemptCount: 1, lastHttpStatus: 400 })
    expect(deliveries.find(item => item.subscriptionId === "WHK-2")).toMatchObject({ status: "delivered", eventType: "channel/webhook-alert", attemptCount: 1, lastHttpStatus: 204, deliveredAt: now() })
    expect(channel.listWebhooks(OWNER, channelId).find(hook => hook.id === "WHK-2")).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    // Delivering an alert does not generate another alert or echo its own telemetry back to any sink.
    expect(channel.listWebhookAlerts(OWNER, channelId)).toHaveLength(1)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0, dead: 0, probesAttempted: 0 })
    expect(calls).toHaveLength(2)

    // Owner acknowledgement is immutable/idempotent, audited once, and never delivered as a business or alert notification.
    expectCode(() => channel.acknowledgeWebhookAlert(WORKER, channelId, "WHA-1"), "channel/forbidden")
    expectCode(() => channel.acknowledgeWebhookAlert({ memberId: "USR-OUTSIDER", role: "member" }, channelId, "WHA-1"), "channel/forbidden")
    expectCode(() => channel.acknowledgeWebhookAlert(OWNER, channelId, "WHA-404"), "webhook/not-found")
    const other = channel.createChannel(OWNER, { requestId: "other-alert-ack", name: "other" })
    expectCode(() => channel.acknowledgeWebhookAlert(OWNER, other.id, "WHA-1"), "webhook/not-found")
    const headBeforeAck = db.read(tx => tx.outbox.head())
    const ackAt = now()
    const acked = channel.acknowledgeWebhookAlert(OWNER, channelId, "WHA-1")
    expect(acked).toMatchObject({ ...disabledAlert, acknowledgedAt: ackAt, acknowledgedBy: OWNER.memberId })
    expect(channel.listWebhookAlerts(OWNER, channelId)[0]).toEqual(acked)
    expect(channel.listWebhookAlerts(WORKER, channelId)[0]).toMatchObject({ acknowledgedAt: ackAt, acknowledgedBy: OWNER.memberId })
    const ackEvents = db.read(tx => tx.outbox.since(headBeforeAck, 100))
    expect(ackEvents.filter(event => event.type === "channel/webhook-alert-acknowledged")).toHaveLength(1)
    expect(ackEvents.find(event => event.type === "channel/webhook-alert-acknowledged")?.payload).toEqual({ channelId, alertId: "WHA-1", webhookId: "WHK-1", acknowledgedBy: OWNER.memberId, acknowledgedAt: ackAt })
    expect(JSON.stringify(ackEvents)).not.toContain("ALERT-SINK-SENSITIVE-BODY")
    const headAfterAck = db.read(tx => tx.outbox.head())
    advance(500)
    expect(channel.acknowledgeWebhookAlert(OWNER, channelId, "WHA-1")).toEqual(acked)
    expect(db.read(tx => tx.outbox.head())).toBe(headAfterAck)
    expect(channel.listWebhookAlerts(OWNER, channelId)[0]).toEqual(acked)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0, dead: 0 })
    expect(calls).toHaveLength(2)
    // Replaying/rotating a business subscription preserves its purpose; an alert sink accepts URL edits only with ["*"].
    const rotated = channel.rotateWebhookSecret(OWNER, channelId, "WHK-2")
    expect(rotated.webhook.purpose).toBe("alerts")
    expect(channel.updateWebhook(OWNER, { channelId, webhookId: "WHK-2", url: "https://hooks.example/alerts-v2" }).url).toBe("https://hooks.example/alerts-v2")
    expectCode(() => channel.updateWebhook(OWNER, { channelId, webhookId: "WHK-2", events: ["channel/message"] }), "channel/invalid-request")
    expect(channel.updateWebhook(OWNER, { channelId, webhookId: "WHK-1", events: ["*"] })).toMatchObject({ id: "WHK-1", purpose: "business", events: ["*"] })
    const businessClose = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/business-close", events: ["channel/message"] }).webhook
    expect(businessClose.events).toEqual(["channel/message"])
    db.close()
  })

  it("auto-disables a failing alert sink once, records the sink failure alert, and never echoes that own alert back to the disabled sink", async () => {
    const { db, channel, channelId, now } = setup()
    const business = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/business-fails", events: ["channel/message"] })
    const sink = channel.registerWebhook(OWNER, { channelId, url: "https://hooks.example/alerts-fail", purpose: "alerts" })
    channel.postMessage(OWNER, { requestId: "sink-failure-business", channelId, bodyMd: "SINK-FAILURE-BODY" })
    const calls: string[] = []
    const fakeFetch = (async (input: string | URL | Request) => { calls.push(String(input)); return new Response(null, { status: 400 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, dead: 1, delivered: 0 })
    expect(calls).toEqual([business.webhook.url])
    expect(channel.listWebhookAlerts(OWNER, channelId).map(alert => [alert.kind, alert.webhookId])).toEqual([["auto_disabled", business.webhook.id]])
    // Next tick: sink receives business auto-disable alert, returns400, dies, disables itself and creates WHA-2 about the sink.
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 0, dead: 1, retried: 0 })
    expect(calls).toEqual([business.webhook.url, sink.webhook.url])
    expect(channel.listWebhooks(OWNER, channelId).find(hook => hook.id === sink.webhook.id)).toMatchObject({ purpose: "alerts", enabled: false, consecutiveFailures: 1, probeFailures: 0 })
    const alerts = channel.listWebhookAlerts(OWNER, channelId)
    expect(alerts.map(alert => [alert.kind, alert.webhookId, alert.reason])).toEqual([["auto_disabled", sink.webhook.id, "dead_delivery"], ["auto_disabled", business.webhook.id, "dead_delivery"]])
    expect(alerts[0]).toMatchObject({ id: "WHA-2", consecutiveFailures: 1, threshold: 1, lastHttpStatus: 400, lastError: "http_400", deliveryId: channel.listWebhookDeliveries(OWNER, channelId).find(item => item.subscriptionId === sink.webhook.id)?.id })
    expect(alerts.every(alert => alert.acknowledgedAt === undefined)).toBe(true)
    expect(db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "channel/webhook-alert")).toHaveLength(2)
    // Sink is now auto-disabled, so its own WHA-2 is never sent back; no further HTTP attempt or self-amplifying alert loop occurs.
    for (let index = 0; index < 3; index += 1) expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0, dead: 0, probesAttempted: 0 })
    expect(calls).toHaveLength(2)
    expect(channel.listWebhookAlerts(OWNER, channelId)).toHaveLength(2)
    expect(channel.listWebhookDeliveries(OWNER, channelId).map(delivery => [delivery.subscriptionId, delivery.eventType, delivery.status, delivery.attemptCount, delivery.lastHttpStatus])).toEqual([
      ["WHK-1", "channel/message", "dead", 1, 400], ["WHK-2", "channel/webhook-alert", "dead", 1, 400],
    ])
    db.close()
  })

  it("elects one durable dispatcher leader across database connections, fences stale leaders, and fails over without duplicate sends", async () => {
    const { db, channel, channelId, now, advance, file } = setup()
    const peer = openMatterDb({ file, workspaceId: "WS-1", now })
    const { webhook, signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/leader", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "leader-msg-1", channelId, bodyMd: "LEADER-FENCED-BODY" })
    advance(1_000)
    expect(() => createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ownerId: " ", now })).toThrow(/ownerId/)
    expect(() => createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, claimTtlMs: 50, timeoutMs: 50, now })).toThrow(/claimTtlMs/)
    let releaseFirst: (response: Response) => void = () => { throw new Error("fetch not started") }
    const calls: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} })
      if (calls.length === 1) return await new Promise<Response>(resolve => { releaseFirst = resolve })
      return new Response(null, { status: 204 })
    }) as typeof fetch
    const options = { fetch: fakeFetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 5_000, maxAttempts: 3, retryBaseMs: 100 }
    const a = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ...options, ownerId: "host-a" })
    const b = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ...options, ownerId: "host-b" })
    const firstAt = now()
    const pendingA = a.tick(firstAt)
    await flushMicrotasks()
    // A holds fencing token 1 and reserves the only delivery before awaiting the receiver.
    expect(calls).toHaveLength(1)
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toEqual({ ownerId: "host-a", fencingToken: 1, leaseExpiresAt: firstAt + 1_000, acquiredAt: firstAt, renewedAt: firstAt })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ status: "pending", attemptCount: 1, nextAttemptAt: firstAt + 5_000, lastAttemptAt: firstAt })
    const inFlightHeaders = calls[0]!.init.headers as Record<string, string>
    expect(inFlightHeaders).toMatchObject({ "matter-delivery-attempt": "1", "matter-webhook-id": webhook.id + ":" + String(channel.listWebhookDeliveries(OWNER, channelId)[0]!.eventSeq) })
    expect(inFlightHeaders["matter-signature"]).toBe(`t=${String(Math.floor(firstAt / 1_000))},v1=${signWebhookPayload(signingSecret, Math.floor(firstAt / 1_000), String(calls[0]!.init.body))}`)

    // While A's lease is live B is a pure follower: it neither scans new events nor sends/probes.
    channel.postMessage(OWNER, { requestId: "leader-msg-2", channelId, bodyMd: "queued while follower" })
    const follower = await b.tick(firstAt + 999)
    expect(follower).toEqual({ scanned: 0, enqueued: 0, delivered: 0, retried: 0, dead: 0, skipped: 0, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0, leader: false, leaseToken: 0 })
    expect(calls).toHaveLength(1)
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toHaveLength(1)

    // After A's lease expires B takes over with a higher fencing token, but must respect A's still-live delivery reservation.
    const takeoverAt = firstAt + 1_000
    const takeover = await b.tick(takeoverAt)
    // B may deliver the newly queued second event, but A's reserved first event is still invisible to B until its visibility deadline.
    expect(takeover).toEqual({ scanned: 1, enqueued: 1, delivered: 1, retried: 0, dead: 0, skipped: 0, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0, leader: true, leaseToken: 2 })
    expect(calls).toHaveLength(2)
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toEqual({ ownerId: "host-b", fencingToken: 2, leaseExpiresAt: takeoverAt + 1_000, acquiredAt: takeoverAt, renewedAt: takeoverAt })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ status: "pending", attemptCount: 1, nextAttemptAt: firstAt + 5_000 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[1]).toMatchObject({ status: "delivered", attemptCount: 1, lastHttpStatus: 204 })
    const followerAgain = await a.tick(takeoverAt + 1)
    expect(followerAgain).toMatchObject({ leader: false, leaseToken: 0, scanned: 0, enqueued: 0, delivered: 0, probesAttempted: 0 })
    expect(await a.tick(takeoverAt + 2)).toMatchObject({ leader: false, leaseToken: 0 })
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "host-b", fencingToken: 2, renewedAt: takeoverAt })
    expect(calls).toHaveLength(2)

    // A's reserved attempt completes. It may settle because nobody reclaimed this attempt; B still owns leadership.
    advance(3)
    releaseFirst(new Response(null, { status: 204 }))
    const settledA = await pendingA
    expect(settledA).toMatchObject({ leader: false, leaseToken: 0, enqueued: 1, delivered: 1, retried: 0, dead: 0, skipped: 0, probesAttempted: 0 })
    expect(calls).toHaveLength(2)
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toMatchObject([
      { status: "delivered", attemptCount: 1, lastHttpStatus: 204, subscriptionId: webhook.id },
      { status: "delivered", attemptCount: 1, lastHttpStatus: 204, subscriptionId: webhook.id },
    ])
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: true, consecutiveFailures: 0 })
    // The first event was sent once (attempt 1 by A), the second once (attempt 1 by B), despite the leadership change.
    expect(calls.map(call => (call.init.headers as Record<string, string>)["matter-delivery-attempt"])).toEqual(["1", "1"])

    // B renews same token within TTL, then after its expiry A reacquires with the next token and delivers a new event exactly once.
    channel.postMessage(OWNER, { requestId: "leader-msg-3", channelId, bodyMd: "queued after failover" })
    expect(await b.tick(takeoverAt + 900)).toMatchObject({ leader: true, leaseToken: 2, enqueued: 1, delivered: 1 })
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toEqual({ ownerId: "host-b", fencingToken: 2, leaseExpiresAt: takeoverAt + 1_900, acquiredAt: takeoverAt, renewedAt: takeoverAt + 900 })
    expect(await b.tick(takeoverAt + 1_200)).toMatchObject({ leader: true, leaseToken: 2, enqueued: 0, delivered: 0, dead: 0 })
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toEqual({ ownerId: "host-b", fencingToken: 2, leaseExpiresAt: takeoverAt + 2_200, acquiredAt: takeoverAt, renewedAt: takeoverAt + 1_200 })
    const reacquired = await a.tick(takeoverAt + 2_200)
    expect(reacquired).toMatchObject({ leader: true, leaseToken: 3, scanned: 0, enqueued: 0, delivered: 0, retried: 0, dead: 0 })
    expect(calls).toHaveLength(3)
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries.map(d => [d.status, d.attemptCount, d.lastHttpStatus])).toEqual([["delivered", 1, 204], ["delivered", 1, 204], ["delivered", 1, 204]])
    expect(JSON.stringify(db.read(tx => tx.channelWebhooks.getDispatcherLease()))).not.toContain(signingSecret)
    peer.close(); db.close()
  })

  it("releases leadership voluntarily on run abort so a successor leads immediately with a higher token", async () => {
    const { db, channel, channelId, now, file } = setup()
    const peer = openMatterDb({ file, workspaceId: "WS-1", now })
    channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/graceful", events: ["channel/message"] })
    const controller = new AbortController()
    const a = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ownerId: "graceful-a", fetch: (async () => new Response(null, { status: 204 })) as typeof fetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 500, intervalMs: 5 })
    const b = createChannelWebhookDispatcher(peer, { resolveHost: resolvePublicHost, ownerId: "graceful-b", fetch: (async () => new Response(null, { status: 204 })) as typeof fetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 500 })
    const started = now()
    const run = a.run(controller.signal)
    // run executes its first tick synchronously through the durable acquisition and first fetch call.
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "graceful-a", fencingToken: 1, leaseExpiresAt: started + 1_000, renewedAt: started, acquiredAt: started })
    expect(await b.tick(started + 1)).toMatchObject({ leader: false, leaseToken: 0 })
    controller.abort()
    await run
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "graceful-a", fencingToken: 1, leaseExpiresAt: 0 })
    expect(a.releaseLeadership()).toBe(false)
    const successorAt = started + 2
    channel.postMessage(OWNER, { requestId: "graceful-msg", channelId, bodyMd: "after graceful handoff" })
    expect(await b.tick(successorAt)).toMatchObject({ leader: true, leaseToken: 2, enqueued: 1, delivered: 1 })
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "graceful-b", fencingToken: 2, leaseExpiresAt: successorAt + 1_000, acquiredAt: successorAt, renewedAt: successorAt })
    expect(b.releaseLeadership()).toBe(true)
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "graceful-b", fencingToken: 2, leaseExpiresAt: 0 })
    peer.close(); db.close()
  })

  it("fences a stale attempt after visibility-timeout reclaim and dead-letters an exhausted crashed attempt without another HTTP send", async () => {
    const { db, channel, channelId, now, advance, file } = setup()
    const peer = openMatterDb({ file, workspaceId: "WS-1", now })
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/reclaim", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "reclaim-msg", channelId, bodyMd: "RECLAIM-BODY" })
    advance(1_000)
    let releaseA: (response: Response) => void = () => { throw new Error("fetch not started") }
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {})
      if (calls.length === 1) return await new Promise<Response>(resolve => { releaseA = resolve })
      return new Response(null, { status: 204 })
    }) as typeof fetch
    // claim TTL 300ms > timeout 100ms; lease TTL 1s. A is paused beyond both before its request resolves.
    const a = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ownerId: "host-a", fetch: fakeFetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 300, maxAttempts: 3, retryBaseMs: 100 })
    const b = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ownerId: "host-b", fetch: fakeFetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 300, maxAttempts: 3, retryBaseMs: 100 })
    const firstAt = now()
    const pendingA = a.tick(firstAt)
    await flushMicrotasks()
    expect(calls).toHaveLength(1)
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ status: "pending", attemptCount: 1, nextAttemptAt: firstAt + 300 })
    advance(1_000)
    expect(await b.tick(now())).toMatchObject({ leader: true, leaseToken: 2, delivered: 1, retried: 0, dead: 0 })
    expect(calls).toHaveLength(2)
    expect(calls.map(init => (init.headers as Record<string, string>)["matter-delivery-attempt"])).toEqual(["1", "2"])
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ status: "delivered", attemptCount: 2, lastHttpStatus: 204, deliveredAt: now() })
    expect(db.read(tx => tx.channelWebhooks.getDispatcherLease())).toMatchObject({ ownerId: "host-b", fencingToken: 2 })
    // The stale attempt resolves much later with a permanent-looking failure; its settlement is fenced out completely.
    releaseA(new Response("late failure", { status: 400 }))
    expect(await pendingA).toMatchObject({ leader: false, leaseToken: 0, delivered: 0, retried: 0, dead: 0 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ status: "delivered", attemptCount: 2, lastHttpStatus: 204 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).not.toHaveProperty("lastReplayedAt")
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).not.toHaveProperty("lastError")
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: true, consecutiveFailures: 0 })
    const outcomes = db.read(tx => tx.outbox.since(0, 400)).filter(e => e.type === "channel/webhook-delivery").map(e => e.payload as { status?: string; attemptCount?: number; lastHttpStatus?: number })
    expect(outcomes).toEqual([{ channelId, deliveryId: channel.listWebhookDeliveries(OWNER, channelId)[0]!.id, subscriptionId: webhook.id, eventType: "channel/message", status: "delivered", attemptCount: 2, nextAttemptAt: now(), replayCount: 0, lastHttpStatus: 204, deliveredAt: now() }])

    // Simulate a process that crashed after reserving the final allowed attempt: the durable row is pending at its visibility deadline with attemptCount == maxAttempts.
    const scoped = channel.createChannel(OWNER, { requestId: "exhausted-channel", name: "exhausted" })
    const exhausted = channel.registerWebhook(OWNER, { channelId: scoped.id, url: "https://receiver.example/exhausted", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "exhausted-msg", channelId: scoped.id, bodyMd: "EXHAUSTED-BODY" })
    const before = calls.length
    const simulatedNow = now()
    const deadTickAt = simulatedNow + 400
    const eventSeq = db.read(tx => tx.outbox.head())
    db.transaction(tx => tx.channelWebhooks.insertDelivery({
      id: `${exhausted.webhook.id}:${String(eventSeq)}`, workspaceId: "WS-1", subscriptionId: exhausted.webhook.id, channelId: scoped.id,
      eventSeq, eventType: "channel/message", payloadJson: JSON.stringify({ messageId: "MSG-exhausted-residual", channelId: scoped.id }),
      status: "pending", attemptCount: 3, nextAttemptAt: simulatedNow, lastAttemptAt: simulatedNow - 1_000, lastError: "http_503", createdAt: simulatedNow - 2_000, updatedAt: simulatedNow - 1_000,
    }))
    expect(await b.tick(deadTickAt)).toMatchObject({ leader: true, delivered: 0, retried: 0, dead: 1, enqueued: 0 })
    expect(calls).toHaveLength(before)
    const deadDelivery = channel.listWebhookDeliveries(OWNER, scoped.id)[0]!
    expect(deadDelivery).toMatchObject({ id: `${exhausted.webhook.id}:${String(eventSeq)}`, status: "dead", attemptCount: 3, lastError: "delivery_attempts_exhausted", subscriptionId: exhausted.webhook.id })
    expect(deadDelivery).not.toHaveProperty("deliveredAt")
    expect(deadDelivery.lastAttemptAt).toBe(deadTickAt)
    expect(channel.listWebhooks(OWNER, scoped.id)[0]).toMatchObject({ enabled: false, consecutiveFailures: 1 })
    expect(JSON.stringify(deadDelivery)).not.toContain("EXHAUSTED-BODY")
    expect(calls).toHaveLength(before)
    peer.close(); db.close()
  })

  it("leases automatic recovery probes across dispatchers and lets only the reservation holder settle a probe", async () => {
    const { db, channel, channelId, now, advance, file } = setup()
    const peer = openMatterDb({ file, workspaceId: "WS-1", now })
    channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/probe-leader", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "probe-leader-business", channelId, bodyMd: "PROBE-LEADER-BODY" })
    let releaseProbe: (response: Response) => void = () => { throw new Error("probe not started") }
    const calls: string[] = []
    let businessAttempts = 0
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const type = (init?.headers as Record<string, string>)["matter-event-type"]
      calls.push(type)
      if (type === "webhook/probe") return await new Promise<Response>(resolve => { releaseProbe = resolve })
      businessAttempts += 1
      return new Response("bad", { status: 400 })
    }) as typeof fetch
    const options = { fetch: fakeFetch, now, timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 5_000, maxAttempts: 3 }
    const a = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ...options, ownerId: "probe-a" })
    const b = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, ...options, ownerId: "probe-b" })
    const failedAt = now()
    expect(await a.tick(failedAt)).toMatchObject({ leader: true, leaseToken: 1, dead: 1, probesAttempted: 0 })
    expect(businessAttempts).toBe(1)
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: false, nextProbeAt: failedAt + 1_000, probeFailures: 0 })
    advance(1_000)
    const probeAt = now()
    const pendingProbe = a.tick(probeAt)
    await flushMicrotasks()
    expect(calls).toEqual(["channel/message", "webhook/probe"])
    // Probe reservation moves nextProbeAt to the visibility deadline; it is not counted failed/succeeded until settled.
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: false, probeFailures: 0, nextProbeAt: probeAt + 5_000 })
    expect(await b.tick(probeAt + 999)).toMatchObject({ leader: false, leaseToken: 0, probesAttempted: 0 })
    expect(calls).toHaveLength(2)
    // A's first lease expired at probeAt and it reacquired as token 2 when starting the probe; B now takes over as token 3.
    expect(await b.tick(probeAt + 1_000)).toMatchObject({ leader: true, leaseToken: 3, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    expect(calls).toHaveLength(2)
    releaseProbe(new Response(null, { status: 204 }))
    expect(await pendingProbe).toMatchObject({ leader: false, leaseToken: 0, probesAttempted: 1, probesSucceeded: 1, probesFailed: 0, dead: 0 })
    expect(calls).toEqual(["channel/message", "webhook/probe"])
    expect(businessAttempts).toBe(1)
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    expect(channel.listWebhooks(OWNER, channelId)[0]).not.toHaveProperty("nextProbeAt")
    const telemetry = db.read(tx => tx.outbox.since(0, 400)).map(e => e.type)
    expect(telemetry.filter(t => t === "channel/webhook-enabled")).toHaveLength(1)
    expect(telemetry.filter(t => t === "channel/webhook-probe-failed")).toHaveLength(0)
    peer.close(); db.close()
  })

  it("never feeds internal webhook-delivery telemetry back into wildcard subscriptions", async () => {
    const { db, channel, channelId, now } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/wildcard" })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.events).toEqual(["*"])
    channel.postMessage(OWNER, { requestId: "wildcard-message", channelId, bodyMd: "one real event" })
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response(null, { status: 204 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1 })
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).toMatchObject({ subscriptionId: webhook.id, eventType: "channel/message", status: "delivered" })
    const telemetry = db.read(tx => tx.outbox.since(0, 200)).filter(event => event.type === "channel/webhook-delivery")
    expect(telemetry.length).toBeGreaterThan(0)
    expect(telemetry.every(event => (event.payload as { channelId?: unknown }).channelId === channelId)).toBe(true)
    // The disposition wakeup exists, but neither it nor any future webhook-* telemetry becomes a new outbound delivery.
    for (let tick = 0; tick < 3; tick += 1) expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0 })
    expect(calls).toHaveLength(1)
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toHaveLength(1)
    db.close()
  })

  it("fences a pre-replay in-flight attempt from settling the new attempt 1 after a dead-letter replay", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/replay-fence", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "replay-fence-message", channelId, bodyMd: "FENCE-BODY" })
    const releases: ((response: Response) => void)[] = []
    const sentAttempts: string[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      sentAttempts.push(String((init?.headers as Record<string, string>)["matter-delivery-attempt"]))
      return await new Promise<Response>(resolve => { releases.push(resolve) })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, ownerId: "fence-leader", timeoutMs: 100, leaseTtlMs: 1_000, claimTtlMs: 300, maxAttempts: 1, retryBaseMs: 100 })
    const oldAt = now()
    const oldTick = dispatcher.tick(oldAt)
    await flushMicrotasks()
    expect(sentAttempts).toEqual(["1"])
    const deliveryId = channel.listWebhookDeliveries(OWNER, channelId)[0]!.id
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ id: deliveryId, status: "pending", attemptCount: 1, nextAttemptAt: oldAt + 300 })
    // The leader's claim deadline expires with its final allowed attempt still in flight; the next tick dead-letters the crashed attempt without sending again.
    advance(2_000)
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1, delivered: 0, retried: 0, enqueued: 0 })
    expect(sentAttempts).toEqual(["1"])
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ id: deliveryId, status: "dead", attemptCount: 1, lastError: "delivery_attempts_exhausted" })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.enabled).toBe(false)
    // Re-enable and replay the same dead delivery; a new attempt 1 is now in flight under replayCount 1.
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, true)).toMatchObject({ enabled: true })
    expect(channel.replayWebhookDelivery(OWNER, channelId, deliveryId)).toMatchObject({ id: deliveryId, status: "pending", attemptCount: 0, replayCount: 1 })
    const newTick = dispatcher.tick(now())
    await flushMicrotasks()
    expect(sentAttempts).toEqual(["1", "1"])
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ id: deliveryId, status: "pending", attemptCount: 1, replayCount: 1, nextAttemptAt: now() + 300 })
    // The old attempt's late permanent failure must be fenced out by the replay generation, leaving the new attempt pending.
    const headBeforeLate = db.read(tx => tx.outbox.head())
    releases[0]!(new Response("late old failure", { status: 400 }))
    expect(await oldTick).toMatchObject({ delivered: 0, retried: 0, dead: 0 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ id: deliveryId, status: "pending", attemptCount: 1, replayCount: 1 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).not.toHaveProperty("lastHttpStatus")
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).not.toHaveProperty("deliveredAt")
    expect(db.read(tx => tx.outbox.head())).toBe(headBeforeLate)
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ enabled: true, consecutiveFailures: 0 })
    // The replay's own attempt still settles normally.
    releases[1]!(new Response(null, { status: 204 }))
    expect(await newTick).toMatchObject({ delivered: 1, dead: 0 })
    expect(channel.listWebhookDeliveries(OWNER, channelId)[0]).toMatchObject({ id: deliveryId, status: "delivered", attemptCount: 1, replayCount: 1, lastHttpStatus: 204 })
    db.close()
  })

  it("treats manual false on an auto-disabled probed subscription as a real disable that clears its probe schedule", async () => {
    const { db, channel, channelId, now, advance } = setup()
    channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/manual-probe-off", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "manual-probe-message", channelId, bodyMd: "MANUAL-PROBE-BODY" })
    const sentTypes: string[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      sentTypes.push(String((init?.headers as Record<string, string>)["matter-event-type"]))
      return new Response(null, { status: 400 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, random: () => 0.5, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    const firstAt = now()
    expect(await dispatcher.tick(firstAt)).toMatchObject({ enqueued: 1, dead: 1, probesAttempted: 0 })
    const view = () => channel.listWebhooks(OWNER, channelId)[0]!
    expect(view()).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: firstAt + 1_000 })
    expect(sentTypes).toEqual(["channel/message"])
    const headBeforeDisable = db.read(tx => tx.outbox.head())
    const disabledAt = now()
    const manuallyDisabled = channel.setWebhookEnabled(OWNER, channelId, webhook.id, false)
    expect(manuallyDisabled).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 0, probeFailures: 0, updatedAt: disabledAt })
    expect(manuallyDisabled).not.toHaveProperty("nextProbeAt")
    expect(view()).not.toHaveProperty("nextProbeAt")
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id))?.nextProbeAt).toBeUndefined()
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id))?.probeFailures).toBe(0)
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id))?.consecutiveFailures).toBe(0)
    const disableEvents = db.read(tx => tx.outbox.since(headBeforeDisable, 100)).filter(event => event.type === "channel/webhook-disabled")
    expect(disableEvents).toHaveLength(1)
    expect(disableEvents[0]?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: false, reason: "manual", by: OWNER.memberId, at: disabledAt })
    const headAfterDisable = db.read(tx => tx.outbox.head())
    expect(channel.setWebhookEnabled(OWNER, channelId, webhook.id, false)).toEqual(manuallyDisabled)
    expect(db.read(tx => tx.outbox.head())).toBe(headAfterDisable)
    // No recovery probe is sent after the manual disable; the subscription stays off.
    advance(10_000)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    expect(sentTypes).toEqual(["channel/message"])
    expect(view()).toMatchObject({ enabled: false, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    expect(await dispatcher.tick(now() + 60_000)).toMatchObject({ probesAttempted: 0 })
    expect(sentTypes).toEqual(["channel/message"])
    db.close()
  })

  it("does not let pending deliveries of a disabled subscription starve enabled subscriptions", async () => {
    const { db, channel, channelId, now, advance } = setup()
    channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/starve-source" })
    for (let index = 0; index < 25; index += 1) channel.postMessage(OWNER, { requestId: `starve-${String(index)}`, channelId, bodyMd: `STARVE-${String(index)}` })
    const other = channel.createChannel(OWNER, { requestId: "starve-other-channel", name: "other" })
    channel.registerWebhook(OWNER, { channelId: other.id, url: "https://receiver.example/starve-target" })
    channel.postMessage(OWNER, { requestId: "starve-target-message", channelId: other.id, bodyMd: "hello" })
    const calls: string[] = []
    const fakeFetch = (async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response(null, { status: 400 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000, maxDeliveriesPerTick: 20 })
    // The first tick trips the 20-delivery page fully inside the first subscription and auto-disables it,
    // leaving its remaining due deliveries pending and earlier than the other subscription's.
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1, skipped: 19 })
    expect(calls).toEqual(["https://receiver.example/starve-source"])
    expect(channel.listWebhookDeliveries(OWNER, other.id)[0]).toMatchObject({ status: "pending", attemptCount: 0 })
    advance(100)
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1, skipped: 0 })
    expect(calls).toEqual(["https://receiver.example/starve-source", "https://receiver.example/starve-target"])
    expect(channel.listWebhookDeliveries(OWNER, other.id)[0]).toMatchObject({ status: "dead", attemptCount: 1, lastHttpStatus: 400 })
    db.close()
  })

  it("dates backoff, status timestamps and signatures at actual send/settlement time after a slow response", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { signingSecret } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/slow" })
    channel.postMessage(OWNER, { requestId: "slow-1", channelId, bodyMd: "first" })
    channel.postMessage(OWNER, { requestId: "slow-2", channelId, bodyMd: "second" })
    const startedAt = now()
    const seen: { timestamp: number; signatureValid: boolean }[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      const timestamp = Number(headers["matter-timestamp"])
      seen.push({ timestamp, signatureValid: headers["matter-signature"] === `t=${String(timestamp)},v1=${signWebhookPayload(signingSecret, timestamp, String(init?.body))}` })
      advance(5_000)
      return new Response(null, { status: 500 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 1_000, timeoutMs: 10_000 })
    await dispatcher.tick(startedAt)
    // The second attempt in the same tick is sent after the first slow response; its signature must not be stale.
    expect(seen).toEqual([
      { timestamp: Math.floor(startedAt / 1_000), signatureValid: true },
      { timestamp: Math.floor((startedAt + 5_000) / 1_000), signatureValid: true },
    ])
    expect(channel.listWebhookDeliveries(OWNER, channelId)).toEqual([
      expect.objectContaining({ attemptCount: 1, status: "pending", lastAttemptAt: startedAt + 5_000, nextAttemptAt: startedAt + 6_000 }),
      expect.objectContaining({ attemptCount: 1, status: "pending", lastAttemptAt: startedAt + 10_000, nextAttemptAt: startedAt + 11_000 }),
    ])
    db.close()
  })

  it("rejects non-public webhook registrations by default and permits only explicitly allowlisted hosts", () => {
    const { db, channel, channelId } = setup()
    const rejected = [
      "https://127.0.0.1/hook", "https://10.0.0.5/hook", "https://172.16.0.1/hook", "https://192.168.1.2/hook",
      "https://169.254.169.254/latest/meta-data", "https://[::1]/hook", "https://[fd00::1]/hook", "https://[fe80::1]/hook",
      "https://localhost/hook", "https://metadata.local/hook", "https://service.internal/hook", "https://router.home.arpa/hook", "http://127.0.0.1:7555/hook",
    ]
    for (const url of rejected) expectCode(() => channel.registerWebhook(OWNER, { channelId, url }), "channel/invalid-request")
    expect(channel.listWebhooks(OWNER, channelId)).toEqual([])
    expect(channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/hook" }).webhook.url).toBe("https://receiver.example/hook")
    expectCode(() => channel.updateWebhook(OWNER, { channelId, webhookId: "WHK-1", url: "https://169.254.169.254/hook" }), "channel/invalid-request")

    const allowed = setup({ webhookAllowedHosts: ["127.0.0.1", "10.0.0.5", "::1", "FD00::1.", "LOCALHOST.", "Service.Internal.", "169.254.169.254"] })
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "http://127.0.0.1:7555/hook" }).webhook.url).toBe("http://127.0.0.1:7555/hook")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://[::1]/hook" }).webhook.url).toBe("https://[::1]/hook")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://10.0.0.5/private" }).webhook.url).toBe("https://10.0.0.5/private")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://[fd00::1]/hook" }).webhook.url).toBe("https://[fd00::1]/hook")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://service.internal/hook" }).webhook.url).toBe("https://service.internal/hook")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://169.254.169.254/hook" }).webhook.url).toBe("https://169.254.169.254/hook")
    // Scheme rules still apply even when the host is allowlisted.
    expectCode(() => allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "http://10.0.0.5/hook" }), "channel/invalid-request")
    expectCode(() => allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "ftp://127.0.0.1/hook" }), "channel/invalid-request")
    expect(allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://receiver.example/public" }).webhook.url).toBe("https://receiver.example/public")
    expectCode(() => allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://192.168.1.1/hook" }), "channel/invalid-request")
    allowed.db.close()
    db.close()
  })

  it("rejects dispatch targets that resolve to non-public addresses without fetching and never auto-recovers forbidden probes", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://rebind.example/hook", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "ssrf-message", channelId, bodyMd: "SSRF-BODY" })
    const fetchCalls: string[] = []
    const fakeFetch = (async (input: string | URL | Request) => { fetchCalls.push(String(input)); return new Response(null, { status: 204 }) }) as typeof fetch
    const resolvedHosts: string[] = []
    let resolved: readonly string[] = ["93.184.216.34", "10.0.0.7"]
    const dispatcher = createChannelWebhookDispatcher(db, {
      fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000,
      resolveHost: async (host) => { resolvedHosts.push(host); return resolved },
    })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 0, retried: 0, dead: 1 })
    expect(fetchCalls).toEqual([])
    expect(resolvedHosts).toEqual(["rebind.example"])
    const dead = channel.listWebhookDeliveries(OWNER, channelId)[0]!
    expect(dead).toMatchObject({ status: "dead", attemptCount: 1, lastError: "webhook_target_forbidden" })
    expect(dead).not.toHaveProperty("lastHttpStatus")
    expect(channel.listWebhooks(OWNER, channelId)[0]).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 1 })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0, retried: 0 })
    expect(fetchCalls).toEqual([])

    // Allowlisted host names skip DNS rejection and can deliver even when their resolver returns an internal address.
    const allowed = setup({ webhookAllowedHosts: ["allowed.internal"] })
    allowed.channel.registerWebhook(OWNER, { channelId: allowed.channelId, url: "https://allowed.internal/hook", events: ["channel/message"] })
    allowed.channel.postMessage(OWNER, { requestId: "allowlisted-msg", channelId: allowed.channelId, bodyMd: "allowed" })
    const allowedCalls: string[] = []
    const allowedResolverCalls: string[] = []
    const allowedDispatcher = createChannelWebhookDispatcher(allowed.db, {
      fetch: (async (input: string | URL | Request) => { allowedCalls.push(String(input)); return new Response(null, { status: 204 }) }) as typeof fetch,
      now: allowed.now, maxAttempts: 3, timeoutMs: 1_000, webhookAllowedHosts: ["allowed.internal"],
      resolveHost: async (host) => { allowedResolverCalls.push(host); return ["127.0.0.1"] },
    })
    expect(await allowedDispatcher.tick(allowed.now())).toMatchObject({ enqueued: 1, delivered: 1, dead: 0 })
    expect(allowedCalls).toEqual(["https://allowed.internal/hook"])
    expect(allowedResolverCalls).toEqual([])
    expect(allowed.channel.listWebhookDeliveries(OWNER, allowed.channelId)[0]).toMatchObject({ status: "delivered", attemptCount: 1 })

    // A literal loopback target registered under an allowlist is still rejected by a dispatcher without that allowlist.
    const literal = setup({ webhookAllowedHosts: ["127.0.0.1"] })
    literal.channel.registerWebhook(OWNER, { channelId: literal.channelId, url: "http://127.0.0.1:7555/hook", events: ["channel/message"] })
    literal.channel.postMessage(OWNER, { requestId: "literal-msg", channelId: literal.channelId, bodyMd: "literal" })
    const literalCalls: string[] = []
    const literalDispatcher = createChannelWebhookDispatcher(literal.db, {
      fetch: (async (input: string | URL | Request) => { literalCalls.push(String(input)); return new Response(null, { status: 204 }) }) as typeof fetch,
      now: literal.now, resolveHost: resolvePublicHost, maxAttempts: 3, timeoutMs: 1_000,
    })
    expect(await literalDispatcher.tick(literal.now())).toMatchObject({ dead: 1, delivered: 0 })
    expect(literalCalls).toEqual([])
    expect(literal.channel.listWebhookDeliveries(OWNER, literal.channelId)[0]).toMatchObject({ status: "dead", lastError: "webhook_target_forbidden" })

    // A probe whose host later resolves internally is never fetched and never auto-enables the subscription.
    const probe = setup()
    probe.channel.updatePolicy(OWNER, { channelId: probe.channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    probe.channel.registerWebhook(OWNER, { channelId: probe.channelId, url: "https://probe-rebind.example/hook", events: ["channel/message"] })
    probe.channel.postMessage(OWNER, { requestId: "probe-ssrf-msg", channelId: probe.channelId, bodyMd: "probe ssrf" })
    let probeResolved: readonly string[] = ["93.184.216.34"]
    let probeStatus = 400
    const probeCalls: string[] = []
    const probeDispatcher = createChannelWebhookDispatcher(probe.db, {
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        probeCalls.push(String((init?.headers as Record<string, string>)["matter-event-type"]))
        return new Response(null, { status: probeStatus })
      }) as typeof fetch,
      now: probe.now, resolveHost: async () => probeResolved, random: () => 0.5, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000,
    })
    expect(await probeDispatcher.tick(probe.now())).toMatchObject({ dead: 1, probesAttempted: 0 })
    expect(probe.channel.listWebhooks(OWNER, probe.channelId)[0]).toMatchObject({ enabled: false, nextProbeAt: probe.now() + 1_000 })
    probeResolved = ["169.254.169.254"]
    probeStatus = 204
    probe.advance(1_000)
    expect(await probeDispatcher.tick(probe.now())).toMatchObject({ probesAttempted: 1, probesSucceeded: 0, probesFailed: 1 })
    expect(probeCalls).toEqual(["channel/message"])
    expect(probe.channel.listWebhooks(OWNER, probe.channelId)[0]).toMatchObject({ enabled: false, probeFailures: 1 })
    expect(probe.channel.listWebhooks(OWNER, probe.channelId)[0]).not.toHaveProperty("nextProbeAt")
    expect(probe.channel.listWebhookAlerts(OWNER, probe.channelId)[0]).toMatchObject({ kind: "probe_failed", reason: "target_forbidden", lastError: "webhook_target_forbidden" })
    probe.advance(10_000)
    expect(await probeDispatcher.tick(probe.now())).toMatchObject({ probesAttempted: 0 })
    expect(probeCalls).toEqual(["channel/message"])
    expect(probe.channel.listWebhooks(OWNER, probe.channelId)[0]).toMatchObject({ enabled: false })
    probe.db.close()
    literal.db.close()
    allowed.db.close()
    db.close()
  })

  it("records outbox retention gaps and still delivers retained events from the new floor", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/gap", events: ["channel/message"] })
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.lastScannedSeq)).toBe(2)
    advance(1_000)
    channel.postMessage(OWNER, { requestId: "gap-lost-message", channelId, bodyMd: "LOST-BODY" })
    advance(1_000)
    channel.postMessage(OWNER, { requestId: "gap-retained-message", channelId, bodyMd: "RETAINED-BODY" })
    expect(db.read(tx => tx.outbox.head())).toBe(4)
    expect(db.read(tx => tx.outbox.prune(2_500))).toBe(3)
    expect(db.read(tx => tx.outbox.minSeq())).toBe(4)
    channel.postMessage(OWNER, { requestId: "gap-new-message", channelId, bodyMd: "NEW-BODY" })
    expect(db.read(tx => tx.outbox.head())).toBe(5)
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response(null, { status: 204 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ scanned: 3, enqueued: 2, delivered: 2, dead: 0 })
    expect(calls).toHaveLength(2)
    const firstEnvelope = JSON.parse(String(calls[0]?.body)) as { type: string; data: { readonly seq?: number; readonly messageId?: string } }
    const secondEnvelope = JSON.parse(String(calls[1]?.body)) as { type: string; data: { readonly seq?: number; readonly messageId?: string } }
    expect(firstEnvelope).toMatchObject({ type: "channel/message", data: { seq: 2, messageId: "MSG-2" } })
    expect(secondEnvelope).toMatchObject({ type: "channel/message", data: { seq: 3, messageId: "MSG-3" } })
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries).toHaveLength(2)
    expect(deliveries[0]).toMatchObject({ eventSeq: 4, eventType: "channel/message", status: "delivered", attemptCount: 1 })
    expect(deliveries[1]).toMatchObject({ eventSeq: 5, eventType: "channel/message", status: "delivered", attemptCount: 1 })
    const resetRows = db.read(tx => tx.outbox.since(0, 100)).filter(row => row.type === "channel/webhook-cursor-reset")
    expect(resetRows).toHaveLength(1)
    expect(resetRows[0]?.payload).toEqual({ channelId, webhookId: webhook.id, reason: "outbox_retention_gap", fromSeq: 3, floorSeq: 4, headSeq: 5, droppedCount: 1 })
    expect(JSON.stringify(resetRows)).not.toContain("LOST-BODY")
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.lastScannedSeq)).toBe(6)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 0, delivered: 0 })
    expect(db.read(tx => tx.channelWebhooks.getSubscription(webhook.id)?.lastScannedSeq)).toBe(db.read(tx => tx.outbox.head()))
    db.close()
  })

  it("reschedules auto-disabled subscriptions when updatePolicy enables probing and actually probes", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/policy-probe", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "policy-probe-msg", channelId, bodyMd: "policy probe" })
    const calls: string[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const type = String((init?.headers as Record<string, string>)["matter-event-type"])
      calls.push(type)
      return new Response(null, { status: type === "webhook/probe" ? 204 : 400 })
    }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1, probesAttempted: 0 })
    const view = () => channel.listWebhooks(OWNER, channelId)[0]!
    expect(view()).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 1 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    const updatedAt = now()
    const policy = channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    expect(JSON.parse(policy.policyJson).webhookProbeIntervalMs).toBe(1_000)
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: updatedAt + 1_000 })
    advance(1_000)
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 1, probesSucceeded: 1, probesFailed: 0 })
    expect(calls).toEqual(["channel/message", "webhook/probe"])
    expect(view()).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    db.close()
  })

  it("recalculates and clears probe schedules on updatePolicy changes and never sends stale probes after probing is disabled", async () => {
    const { db, channel, channelId, now, advance } = setup()
    channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/policy-clear", events: ["channel/message"] })
    channel.postMessage(OWNER, { requestId: "policy-clear-msg", channelId, bodyMd: "policy clear" })
    let calls = 0
    let status = 400
    const fakeFetch = (async () => { calls += 1; return new Response(null, { status }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { resolveHost: resolvePublicHost, fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
    expect(await dispatcher.tick(now())).toMatchObject({ dead: 1 })
    const view = () => channel.listWebhooks(OWNER, channelId)[0]!
    expect(view()).toMatchObject({ id: webhook.id, enabled: false, consecutiveFailures: 1, probeFailures: 0, nextProbeAt: now() + 1_000 })
    advance(400)
    const rescheduledAt = now()
    channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 2_000 } })
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, nextProbeAt: rescheduledAt + 2_000 })
    channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 0 } })
    expect(view()).toMatchObject({ enabled: false, consecutiveFailures: 1, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    // Even a stale schedule that survives a policy change is cleared by the dispatcher without any fetch.
    db.transaction(tx => tx.channelWebhooks.updateSubscriptionProbe(webhook.id, 2, now() + 1_000, now()))
    advance(1_000)
    status = 204
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    expect(calls).toBe(1)
    expect(view()).toMatchObject({ enabled: false, probeFailures: 0 })
    expect(view()).not.toHaveProperty("nextProbeAt")
    db.close()
  })

  it("does not rearm manually disabled subscriptions when probe policy changes", async () => {
    const { db, channel, channelId, now, advance } = setup()
    const first = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/manual-one", events: ["channel/message"] }).webhook
    const second = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/enabled-two", events: ["channel/message"] }).webhook
    expect(channel.setWebhookEnabled(OWNER, channelId, first.id, false)).toMatchObject({ enabled: false, consecutiveFailures: 0, probeFailures: 0 })
    expect(channel.listWebhooks(OWNER, channelId).find(hook => hook.id === second.id)).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    channel.updatePolicy(OWNER, { channelId, policy: { webhookFailureThreshold: 1, webhookProbeIntervalMs: 1_000 } })
    const view = (id: string) => channel.listWebhooks(OWNER, channelId).find(hook => hook.id === id)!
    expect(view(first.id)).toMatchObject({ enabled: false, consecutiveFailures: 0, probeFailures: 0 })
    expect(view(first.id)).not.toHaveProperty("nextProbeAt")
    expect(view(second.id)).toMatchObject({ enabled: true, consecutiveFailures: 0, probeFailures: 0 })
    expect(view(second.id)).not.toHaveProperty("nextProbeAt")
    channel.postMessage(OWNER, { requestId: "manual-policy-msg", channelId, bodyMd: "to enabled only" })
    const calls: string[] = []
    const dispatcher = createChannelWebhookDispatcher(db, {
      resolveHost: resolvePublicHost,
      fetch: (async (input: string | URL | Request) => { calls.push(String(input)); return new Response(null, { status: 204 }) }) as typeof fetch,
      now, maxAttempts: 3, timeoutMs: 1_000,
    })
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 1, probesAttempted: 0 })
    expect(calls).toEqual(["https://receiver.example/enabled-two"])
    advance(10_000)
    expect(await dispatcher.tick(now())).toMatchObject({ probesAttempted: 0, probesSucceeded: 0, probesFailed: 0 })
    expect(calls).toHaveLength(1)
    expect(view(first.id)).toMatchObject({ enabled: false })
    expect(view(first.id)).not.toHaveProperty("nextProbeAt")
    channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 2_000 } })
    expect(view(first.id)).not.toHaveProperty("nextProbeAt")
    channel.updatePolicy(OWNER, { channelId, policy: { webhookProbeIntervalMs: 0 } })
    expect(view(first.id)).not.toHaveProperty("nextProbeAt")
    db.close()
  })
})
