import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { ChannelError, createAgentChannelService, createChannelWebhookDispatcher, MAX_REQUEST_WINDOW_RULES, type AgentChannelService, type ChannelMember } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
const VIEWER: ChannelMember = { memberId: "USR-V", role: "viewer" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function host() {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-governance-"))
  dirs.push(dir)
  let clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => clock })
  const channel: AgentChannelService = createAgentChannelService(db, { workspaceId: "WS-1", now: () => clock })
  const ownerChannel = channel.createChannel(OWNER, { requestId: "create", name: "governed", policy: { leaseMs: 1_000, maxAttempts: 2, retryBaseMs: 20 } })
  channel.addParticipant(OWNER, ownerChannel.id, WORKER.memberId, "worker")
  channel.addParticipant(OWNER, ownerChannel.id, VIEWER.memberId, "observer")
  return { db, channel, channelId: ownerChannel.id, now: () => clock, advance(ms: number) { clock += ms } }
}

function expectCode(fn: () => unknown, code: string): void {
  try { fn(); throw new Error("expected failure") } catch (error) {
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe(code)
  }
}

function request(env: ReturnType<typeof host>, requestId: string) {
  return env.channel.requestHandoff(OWNER, { requestId, channelId: env.channelId, assigneeId: WORKER.memberId, bodyMd: `request ${requestId}` })
}

describe("named multi-rule multi-window request quotas", () => {
  it("validates bounded names, positive integer limits/windows and case-insensitive uniqueness atomically", () => {
    const env = host()
    let attempts = 0
    const create = (policy: unknown) => env.channel.createChannel(OWNER, { requestId: `bad-${String(++attempts)}`, name: "bad", policy: policy as never })
    expectCode(() => create({ requestWindows: "burst" }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [null] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [[]] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [{ name: "", maxRequests: 1, windowMs: 100 }] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [{ name: "   ", maxRequests: 1, windowMs: 100 }] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [{ name: "x".repeat(65), maxRequests: 1, windowMs: 100 }] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [{ name: "bad\nname", maxRequests: 1, windowMs: 100 }] }), "channel/invalid-request")
    expectCode(() => create({ requestWindows: [{ name: "Burst", maxRequests: 1, windowMs: 100 }, { name: " burst ", maxRequests: 2, windowMs: 200 }] }), "channel/invalid-request")
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "2", null]) {
      expectCode(() => create({ requestWindows: [{ name: "burst", maxRequests: bad, windowMs: 100 }] }), "channel/invalid-request")
      expectCode(() => create({ requestWindows: [{ name: "burst", maxRequests: 1, windowMs: bad }] }), "channel/invalid-request")
    }
    const tooMany = Array.from({ length: MAX_REQUEST_WINDOW_RULES + 1 }, (_, index) => ({ name: `rule-${String(index)}`, maxRequests: 1, windowMs: 100 }))
    expectCode(() => create({ requestWindows: tooMany }), "channel/invalid-request")
    expect(env.channel.listChannels(OWNER)).toHaveLength(1)
    env.db.close()
  })

  it("persists named rules, patches them with other policy fields, and clears them via explicit null without partial mutation", () => {
    const env = host()
    const rules = [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 5, windowMs: 10_000 }]
    const created = env.channel.createChannel(OWNER, { requestId: "named-policy", name: "Named Policy", policy: { leaseMs: 500, maxAttempts: 2, retryBaseMs: 10, requestWindows: [{ name: " burst ", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 5, windowMs: 10_000 }, { name: "生长窗口", maxRequests: 7, windowMs: 20_000 }] } })
    expect(JSON.parse(created.policyJson).requestWindows).toEqual([...rules, { name: "生长窗口", maxRequests: 7, windowMs: 20_000 }])
    const patched = env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { leaseMs: 600, requestWindows: rules } })
    expect(JSON.parse(patched.policyJson)).toMatchObject({ leaseMs: 600, maxAttempts: 2, retryBaseMs: 10, requestWindows: rules })
    const beforeInvalid = patched.policyJson
    expectCode(() => env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { leaseMs: 999, requestWindows: [{ name: "burst", maxRequests: 0, windowMs: 100 }] } }), "channel/invalid-request")
    expectCode(() => env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { leaseMs: 999, requestWindows: [{ name: "BURST", maxRequests: 1, windowMs: 100 }, { name: "Burst", maxRequests: 2, windowMs: 200 }] } }), "channel/invalid-request")
    expect(env.channel.getChannel(OWNER, created.id).channel.policyJson).toBe(beforeInvalid)
    const emptied = env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { requestWindows: [] } })
    expect(JSON.parse(emptied.policyJson)).not.toHaveProperty("requestWindows")
    expect(JSON.parse(env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { requestWindows: rules } }).policyJson).requestWindows).toEqual(rules)
    const cleared = env.channel.updatePolicy(OWNER, { channelId: created.id, policy: { requestWindows: null } })
    expect(JSON.parse(cleared.policyJson)).not.toHaveProperty("requestWindows")
    expect(JSON.parse(cleared.policyJson)).toMatchObject({ leaseMs: 600, maxAttempts: 2, retryBaseMs: 10 })
    expect(db(env)).toContain('"type":"channel/policy-updated"')
    env.db.close()
  })

  it("enforces every named window and the legacy pair together, including boundary expiry and manual retry admission", () => {
    const env = host()
    env.channel.updatePolicy(OWNER, { channelId: env.channelId, policy: { maxRequestsPerWindow: 5, requestWindowMs: 10_000, requestWindows: [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 3, windowMs: 5_000 }] } })
    const first = request(env, "r1")
    const second = request(env, "r2")
    const blockedBurst = (() => { try { request(env, "r3-too-fast"); return undefined } catch (error) { return error } })()
    expect(blockedBurst).toBeInstanceOf(ChannelError)
    expect((blockedBurst as ChannelError).code).toBe("channel/rate-limited")
    expect((blockedBurst as ChannelError).message).toContain('request quota "burst" allows 2 new handoffs per 1000ms')
    expect(env.channel.listHandoffs(OWNER, env.channelId)).toHaveLength(2)
    // Same requestId remains idempotent and returns the original handoff even while a new request would be limited.
    expect(request(env, "r2")).toEqual(second)
    env.advance(1_000)
    expect(request(env, "r3-after-burst").handoff.status).toBe("queued")
    env.advance(1_000)
    const blockedSustained = (() => { try { request(env, "r4-sustained"); return undefined } catch (error) { return error } })()
    expect(blockedSustained).toBeInstanceOf(ChannelError)
    expect((blockedSustained as ChannelError).message).toContain('request quota "sustained" allows 3 new handoffs per 5000ms')
    // A manual retry also counts as a new handoff against the same named rule.
    env.channel.accept(WORKER, { requestId: "accept-first", handoffId: first.handoff.id })
    env.channel.fail(WORKER, { requestId: "fail-first", handoffId: first.handoff.id, leaseVersion: 1, errorCode: "NAMED_RETRY_PROBE", retryable: false })
    expectCode(() => env.channel.retry(OWNER, { requestId: "retry-blocked", handoffId: first.handoff.id }), "channel/rate-limited")
    env.advance(3_000)
    // At t=6000 the two t=1000 handoffs are exactly at the exclusive old boundary; sustained admits the fourth handoff.
    expect(request(env, "r4-after-sustained").handoff.status).toBe("queued")
    // Legacy pair still applies independently and is not disabled by named rules.
    env.channel.updatePolicy(OWNER, { channelId: env.channelId, policy: { maxRequestsPerWindow: 3, requestWindowMs: 20_000, requestWindows: null } })
    env.advance(10)
    const legacy = (() => { try { request(env, "legacy-blocks"); return undefined } catch (error) { return error } })()
    expect((legacy as ChannelError).message).toContain("allows 3 new handoffs per 20000ms")
    env.db.close()
  })
})

function db(env: ReturnType<typeof host>): string {
  return JSON.stringify(env.db.read(tx => tx.outbox.since(0, 500)))
}

describe("durable dispatcher leader health read model", () => {
  it("reports unclaimed, active/renewed, released, expired and reacquired fenced leadership without mutating the lease", async () => {
    const env = host()
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toEqual({ state: "unclaimed", observedAt: 1_000, remainingMs: 0 })
    expectCode(() => env.channel.getDispatcherHealth(WORKER, env.channelId), "channel/forbidden")
    expectCode(() => env.channel.getDispatcherHealth(VIEWER, env.channelId), "channel/forbidden")
    expectCode(() => env.channel.getDispatcherHealth(OWNER, "CHN-404"), "channel/not-found")
    const fakeFetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch
    const first = createChannelWebhookDispatcher(env.db, { fetch: fakeFetch, now: env.now, ownerId: "leader-a", leaseTtlMs: 5_000, timeoutMs: 100, maxAttempts: 1, retryBaseMs: 100 })
    expect(await first.tick(env.now())).toMatchObject({ leader: true, leaseToken: 1 })
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toEqual({ state: "active", observedAt: 1_000, remainingMs: 5_000, leaderId: "leader-a", fencingToken: 1, leaseExpiresAt: 6_000, acquiredAt: 1_000, renewedAt: 1_000 })
    env.advance(1_000)
    expect(await first.tick(env.now())).toMatchObject({ leader: true, leaseToken: 1 })
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toEqual({ state: "active", observedAt: 2_000, remainingMs: 5_000, leaderId: "leader-a", fencingToken: 1, leaseExpiresAt: 7_000, acquiredAt: 1_000, renewedAt: 2_000 })
    expect(first.releaseLeadership()).toBe(true)
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toEqual({ state: "released", observedAt: 2_000, remainingMs: 0, leaderId: "leader-a", fencingToken: 1, leaseExpiresAt: 0, acquiredAt: 1_000, renewedAt: 2_000 })
    expect(first.releaseLeadership()).toBe(false)
    const second = createChannelWebhookDispatcher(env.db, { fetch: fakeFetch, now: env.now, ownerId: "leader-b", leaseTtlMs: 5_000, timeoutMs: 100, maxAttempts: 1, retryBaseMs: 100 })
    expect(await second.tick(env.now())).toMatchObject({ leader: true, leaseToken: 2 })
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toMatchObject({ state: "active", observedAt: 2_000, remainingMs: 5_000, leaderId: "leader-b", fencingToken: 2, leaseExpiresAt: 7_000, acquiredAt: 2_000, renewedAt: 2_000 })
    env.advance(5_000)
    const storedBeforeHealth = env.db.read(tx => tx.channelWebhooks.getDispatcherLease())
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toMatchObject({ state: "expired", observedAt: 7_000, remainingMs: 0, leaderId: "leader-b", fencingToken: 2, leaseExpiresAt: 7_000, acquiredAt: 2_000, renewedAt: 2_000 })
    // Health read is observational: it never releases/reacquires or increments the fencing token.
    expect(env.db.read(tx => tx.channelWebhooks.getDispatcherLease())).toEqual(storedBeforeHealth)
    expect(await second.tick(env.now())).toMatchObject({ leader: true, leaseToken: 3 })
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toMatchObject({ state: "active", observedAt: 7_000, remainingMs: 5_000, leaderId: "leader-b", fencingToken: 3, leaseExpiresAt: 12_000, acquiredAt: 7_000, renewedAt: 7_000 })
    // Archived channels remain readable for the owner's governance history; non-owners remain forbidden.
    env.channel.archiveChannel(OWNER, env.channelId)
    expect(env.channel.getDispatcherHealth(OWNER, env.channelId)).toMatchObject({ state: "active", leaderId: "leader-b", fencingToken: 3 })
    expectCode(() => env.channel.getDispatcherHealth(WORKER, env.channelId), "channel/forbidden")
    env.db.close()
  })
})
