import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ChannelError, createAgentChannelService, createChannelWebhookDispatcher, signWebhookPayload, type AgentChannelService, type ChannelMember } from "../src/index.ts"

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
    // New event after cursor; 400 is a permanent dead letter with no retry.
    channel.postMessage(OWNER, { requestId: "m2", channelId, bodyMd: "second body" })
    advance(100)
    expect(await dispatcher.tick(now())).toMatchObject({ enqueued: 1, delivered: 0, retried: 0, dead: 1 })
    const deliveries = channel.listWebhookDeliveries(OWNER, channelId)
    expect(deliveries.map(d => [d.eventSeq, d.status, d.attemptCount, d.lastHttpStatus])).toEqual([[deliveries[0]!.eventSeq, "dead", 3, 503], [deliveries[1]!.eventSeq, "dead", 1, 400]])
    const deadId = deliveries[0]!.id
    expectCode(() => channel.replayWebhookDelivery(WORKER, channelId, deadId), "channel/forbidden")
    const replayed = channel.replayWebhookDelivery(OWNER, channelId, deadId)
    expect(replayed).toMatchObject({ id: deadId, subscriptionId: webhook.id, status: "pending", attemptCount: 0, nextAttemptAt: now(), eventType: "channel/message" })
    expect(replayed).not.toHaveProperty("lastError")
    expect(db.read(tx => tx.outbox.since(0, 200)).filter(e => e.type === "channel/webhook-delivery").at(-1)?.payload).toMatchObject({ channelId, deliveryId: deadId, status: "pending", attemptCount: 0 })
    expect(replayed).not.toHaveProperty("lastHttpStatus")
    expect(replayed).not.toHaveProperty("deliveredAt")
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, deadId), "webhook/invalid-state")
    expectCode(() => channel.replayWebhookDelivery(OWNER, channelId, "missing-delivery"), "webhook/not-found")
    advance(100)
    expect(await dispatcher.tick(now())).toMatchObject({ delivered: 1, dead: 0 })
    expect(channel.listWebhookDeliveries(OWNER, channelId).find(d => d.id === deadId)).toMatchObject({ status: "delivered", attemptCount: 1, lastHttpStatus: 204 })
    expect(channel.listWebhookDeliveries(OWNER, channelId).filter(d => d.status === "dead")).toHaveLength(1)
    // A later subscription starts at the current outbox head and does not receive old messages.
    const later = channel.registerWebhook(OWNER, { channelId, url: "https://receiver.example/later", events: ["channel/message"] })
    expect(db.read(tx => tx.channelWebhooks.getSubscription(later.webhook.id)?.startSeq)).toBe(db.read(tx => tx.outbox.head()))
    expect(later.signingSecret).not.toBe(signingSecret)
    db.close()
  })
})
