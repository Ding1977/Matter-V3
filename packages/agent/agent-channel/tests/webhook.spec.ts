import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ChannelError, createAgentChannelService, createChannelWebhookDispatcher, signWebhookPayload, WEBHOOK_MAX_REPLAYS, WEBHOOK_REPLAY_COOLDOWN_MS, type AgentChannelService, type ChannelMember } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup(): { db: MatterDb; channel: AgentChannelService; advance(ms: number): void; now(): number; channelId: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-webhook-"))
  dirs.push(dir)
  let clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => clock })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1", now: () => clock })
  const created = channel.createChannel(OWNER, { requestId: "ch", name: "hooks" })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  return { db, channel, channelId: created.id, advance(ms) { clock += ms }, now: () => clock }
}

function expectCode(fn: () => unknown, code: string): void {
  try { fn(); throw new Error("expected ChannelError") } catch (error) {
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe(code)
  }
}

describe("Agent Channel webhook registration", () => {
  it("requires channel.manage ownership, returns the signing secret once, validates URLs/events, and removes subscriptions with deliveries", () => {
    const { db, channel, channelId } = setup()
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, retryMaxMs: 150, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 5, retryBaseMs: 100, timeoutMs: 1_000 })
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
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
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
    expect(failedProbeWakeups[0]?.payload).toMatchObject({ channelId, webhookId: webhook.id, enabled: false, probeAttempt: 1, probeFailures: 1, reason: "probe_failed", lastHttpStatus: 503, lastError: "http_503", nextProbeAt: 3000 })
    expect(JSON.stringify(failedProbeWakeups)).not.toContain(signingSecret)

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
    db.close()
  })

  it("never feeds internal webhook-delivery telemetry back into wildcard subscriptions", async () => {
    const { db, channel, channelId, now } = setup()
    const { webhook } = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/wildcard" })
    expect(channel.listWebhooks(OWNER, channelId)[0]?.events).toEqual(["*"])
    channel.postMessage(OWNER, { requestId: "wildcard-message", channelId, bodyMd: "one real event" })
    const calls: RequestInit[] = []
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response(null, { status: 204 }) }) as typeof fetch
    const dispatcher = createChannelWebhookDispatcher(db, { fetch: fakeFetch, now, maxAttempts: 3, retryBaseMs: 100, timeoutMs: 1_000 })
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
})
