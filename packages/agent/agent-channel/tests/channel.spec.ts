import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb, MATTER_SCHEMA_VERSION } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { CHANNEL_WORKER_ONLINE_TTL_MS, ChannelError, createAgentChannelService, type AgentChannelService, type ChannelMember } from "../src/index.ts"
import { decide } from "@matter/authorize"
import type { AuthorizationAction } from "@matter/vocab"

const dirs: string[] = []
const ALICE: ChannelMember = { memberId: "USR-A", role: "member" }
const BOB: ChannelMember = { memberId: "USR-B", role: "member" }
const EVE: ChannelMember = { memberId: "USR-E", role: "viewer" }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function host(): { db: MatterDb; channel: AgentChannelService; advance(ms: number): void } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-"))
  dirs.push(dir)
  let clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => clock })
  const channel = createAgentChannelService(db, { now: () => clock, workspaceId: "WS-1" })
  return { db, channel, advance(ms) { clock += ms } }
}

function expectCode(fn: () => unknown, code: string): void {
  try { fn(); throw new Error("expected failure") } catch (error) {
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe(code)
  }
}

function setup() {
  const env = host()
  const channel = env.channel.createChannel(ALICE, { requestId: "create-1", name: "build", policy: { leaseMs: 100, maxAttempts: 2, retryBaseMs: 20 } })
  env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
  env.channel.addParticipant(ALICE, channel.id, EVE.memberId, "observer")
  return { ...env, created: channel }
}

describe("Agent Channel messages", () => {
  it("creates participant-scoped channels and rejects unauthorized callers", () => {
    const { db, channel } = setup()
    expect(MATTER_SCHEMA_VERSION).toBe(30)
    expect(channel.listChannels(ALICE).map(c => c.id)).toEqual(["CHN-1"])
    expect(channel.listChannels(BOB).map(c => c.id)).toEqual(["CHN-1"])
    expect(channel.listChannels({ memberId: "USR-X", role: "member" })).toEqual([])
    expectCode(() => channel.getChannel({ memberId: "USR-X", role: "member" }, "CHN-1"), "channel/forbidden")
    expectCode(() => channel.createChannel(EVE, { requestId: "v", name: "no" }), "channel/forbidden")
    expectCode(() => channel.addParticipant(BOB, "CHN-1", "USR-X", "worker"), "channel/forbidden")
    // Membership existence is enforced by the authenticated transport; strings are domain ids.
    expect(channel.listChannels(ALICE)).toHaveLength(1)
    expect(channel.getChannel(ALICE, "CHN-1").participants.map(p => [p.memberId, p.role])).toEqual([
      ["USR-A", "owner"], ["USR-B", "worker"], ["USR-E", "observer"],
    ])
    const tables = db.read(tx => tx.agentChannels.get("CHN-1"))
    expect(tables?.createdBy).toBe("USR-A")
  })

  it("registers workers, refreshes presence heartbeats and expires offline after the TTL", () => {
    const env = host()
    env.db.transaction((tx) => {
      for (const [id, email, name, role, kind] of [
        ["USR-A", "alice@example.com", "Alice", "member", "human"],
        ["USR-B", "bob@example.com", "Bob", "member", "agent"],
        ["USR-E", "eve@example.com", "Eve", "viewer", "human"],
      ] as const) {
        tx.users.insert({ id, email, name, status: "active", kind, createdAt: 1 })
        tx.workspaces.upsertMember({ workspaceId: "WS-1", userId: id, role, at: 1 })
      }
    })
    const channel = env.channel.createChannel(ALICE, { requestId: "workers-ch", name: "workers" })
    env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
    const registered = env.channel.registerWorker(BOB, { runtime: "codex", workerId: "worker-bob" })
    expect(registered).toMatchObject({ workspaceId: "WS-1", memberId: "USR-B", workerId: "worker-bob", runtime: "codex", lastHeartbeatAt: 1_000, registeredAt: 1_000 })
    expect(env.channel.listWorkers(ALICE, channel.id)).toEqual([{
      memberId: "USR-B", name: "Bob", kind: "agent", workerId: "worker-bob", runtime: "codex",
      registered: true, online: true, lastHeartbeatAt: 1_000,
    }])
    env.advance(CHANNEL_WORKER_ONLINE_TTL_MS + 1)
    expect(env.channel.listWorkers(ALICE, channel.id)[0]).toMatchObject({ registered: true, online: false })
    const heartbeated = env.channel.heartbeatWorker(BOB)
    expect(heartbeated.lastHeartbeatAt).toBe(1_000 + CHANNEL_WORKER_ONLINE_TTL_MS + 1)
    expect(heartbeated.registeredAt).toBe(1_000)
    expect(env.channel.listWorkers(ALICE, channel.id)[0]).toMatchObject({ online: true })
    expectCode(() => env.channel.registerWorker({ memberId: "USR-X", role: "member" }, { runtime: "x" }), "channel/forbidden")
    expectCode(() => env.channel.heartbeatWorker(EVE), "channel/not-found")
    expectCode(() => env.channel.registerWorker(BOB, { runtime: " " }), "channel/invalid-request")
    expectCode(() => env.channel.registerWorker(BOB, { workerId: " ".repeat(3) }), "channel/invalid-request")
    expectCode(() => env.channel.listWorkers(EVE, channel.id), "channel/forbidden")
    env.db.close()
  })

  it("orders durable messages per channel, is idempotent, keeps bodies out of outbox, and tracks cursors", () => {
    const { db, channel } = setup()
    const first = channel.postMessage(ALICE, { requestId: "m1", channelId: "CHN-1", bodyMd: "secret body one" })
    const replay = channel.postMessage(ALICE, { requestId: "m1", channelId: "CHN-1", bodyMd: "changed retry" })
    expect(replay).toEqual(first)
    const second = channel.postMessage(BOB, { requestId: "m2", channelId: "CHN-1", bodyMd: "reply body two", replyToMessageId: first.id })
    expect([first.id, first.seq, second.kind, second.replyToMessageId]).toEqual(["MSG-1", 1, "reply", "MSG-1"])
    const read = channel.readMessages(BOB, "CHN-1")
    expect(read.messages.map(m => m.bodyMd)).toEqual(["secret body one", "reply body two"])
    expect(read.nextSeq).toBe(2)
    expect(channel.getCursor(BOB, "CHN-1").lastReadSeq).toBe(2)
    expect(channel.getCursor(BOB, "CHN-1").lastAckedSeq).toBe(0)
    expect(channel.ackMessages(BOB, "CHN-1", 1).lastAckedSeq).toBe(1)
    expect(channel.readMessages(BOB, "CHN-1", { since: 1 }).messages.map(m => m.id)).toEqual(["MSG-2"])
    const outbox = db.read(tx => tx.outbox.since(0, 100))
    const messageEvents = outbox.filter(e => e.type === "channel/message")
    expect(messageEvents).toHaveLength(2)
    expect(JSON.stringify(messageEvents)).not.toContain("secret body")
    expect(JSON.stringify(messageEvents)).not.toContain("reply body")
    expectCode(() => channel.postMessage(EVE, { requestId: "o", channelId: "CHN-1", bodyMd: "nope" }), "channel/forbidden")
    expectCode(() => channel.postMessage({ memberId: "USR-X", role: "member" }, { requestId: "x", channelId: "CHN-1", bodyMd: "nope" }), "channel/forbidden")
    expectCode(() => channel.readMessages({ memberId: "USR-X", role: "member" }, "CHN-1"), "channel/forbidden")
    expectCode(() => channel.postMessage(ALICE, { requestId: "bad", channelId: "CHN-1", bodyMd: "x".repeat(65_537) }), "channel/invalid-request")
  })

  it("removes participants, prevents owner removal, and archives read-only", () => {
    const { channel, db } = setup()
    expectCode(() => channel.removeParticipant(ALICE, "CHN-1", ALICE.memberId), "channel/invalid-request")
    expectCode(() => channel.setParticipantRole(ALICE, "CHN-1", ALICE.memberId, "worker"), "channel/invalid-request")
    expect(channel.setParticipantRole(ALICE, "CHN-1", BOB.memberId, "observer").role).toBe("observer")
    expect(channel.removeParticipant(ALICE, "CHN-1", EVE.memberId)).toBe(true)
    expectCode(() => channel.postMessage(BOB, { requestId: "ro", channelId: "CHN-1", bodyMd: "no" }), "channel/forbidden")
    expect(channel.archiveChannel(ALICE, "CHN-1").archivedAt).toBeDefined()
    expectCode(() => channel.postMessage(ALICE, { requestId: "arch", channelId: "CHN-1", bodyMd: "no" }), "channel/archived")
    expect(db.read(tx => tx.outbox.since(0, 100).some(e => e.type === "channel/archived"))).toBe(true)
  })
})

describe("Agent Channel handoffs", () => {
  it("uses a request message as content truth, leases it once, and emits body-free completion wake", () => {
    const { db, channel, advance } = setup()
    const { handoff, message } = channel.requestHandoff(ALICE, { requestId: "req-1", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "please inspect SECRET-TOKEN" })
    expect(handoff).toMatchObject({ id: "DSP-1", status: "queued", attemptCount: 0, requestMessageId: message.id })
    expect(channel.requestHandoff(ALICE, { requestId: "req-1", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "retry" }).handoff).toEqual(handoff)
    expect(channel.inbox(BOB).map(h => h.id)).toEqual(["DSP-1"])
    expect(channel.inbox(ALICE)).toEqual([])
    expectCode(() => channel.accept(ALICE, { requestId: "a", handoffId: "DSP-1" }), "channel/forbidden")
    advance(5)
    const leased = channel.accept(BOB, { requestId: "accept-1", handoffId: "DSP-1" })
    expect(leased).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1, leaseExpiresAt: 1_105 })
    expectCode(() => channel.accept(BOB, { requestId: "accept-2", handoffId: "DSP-1" }), "handoff/invalid-state")
    const renewed = channel.heartbeat(BOB, "DSP-1", 1)
    expect(renewed.leaseExpiresAt).toBe(1_105)
    expectCode(() => channel.heartbeat(ALICE, "DSP-1", 1), "channel/forbidden")
    advance(10)
    const done = channel.complete(BOB, { requestId: "done-1", handoffId: "DSP-1", leaseVersion: 1, bodyMd: "RESULT-BODY" })
    expect(done.handoff).toMatchObject({ status: "completed", resultMessageId: done.message.id })
    expect(done.message).toMatchObject({ kind: "result", requestMessageId: message.id, bodyMd: "RESULT-BODY" })
    expect(channel.readMessages(ALICE, "CHN-1").messages.map(m => m.kind)).toEqual(["request", "result"])
    expect(channel.complete(BOB, { requestId: "done-1", handoffId: "DSP-1", leaseVersion: 1, bodyMd: "diff rent" })).toEqual(done)
    const events = db.read(tx => tx.outbox.since(0, 100)).filter(e => e.type.startsWith("handoff/"))
    expect(events.map(e => e.type)).toEqual(["handoff/queued", "handoff/leased", "handoff/completed"])
    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain("SECRET-TOKEN")
    expect(serialized).not.toContain("RESULT-BODY")
    expect(events.at(-1)?.payload).toMatchObject({ handoffId: "DSP-1", resultMessageId: done.message.id })
  })

  it("fences stale workers after lease expiry and bounds retry attempts into dead letter", () => {
    const { channel, advance } = setup()
    channel.requestHandoff(ALICE, { requestId: "r1", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "work" })
    const first = channel.accept(BOB, { requestId: "a1", handoffId: "DSP-1" })
    expect(first).toMatchObject({ leaseVersion: 1, attemptCount: 1, leaseExpiresAt: 1_100 })
    advance(100)
    const recovered = channel.recoverExpired()
    expect(recovered[0]).toMatchObject({ status: "retry_wait", attemptCount: 1, availableAt: 1_120, errorCode: "lease_expired" })
    expect(channel.inbox(BOB)).toEqual([])
    advance(20)
    const released = channel.releaseDue()
    expect(released[0]).toMatchObject({ status: "queued", attemptCount: 1 })
    const second = channel.accept(BOB, { requestId: "a2", handoffId: "DSP-1" })
    expect(second).toMatchObject({ status: "leased", attemptCount: 2, leaseVersion: 2 })
    expectCode(() => channel.complete(BOB, { requestId: "stale", handoffId: "DSP-1", leaseVersion: 1, bodyMd: "old" }), "channel/lease-invalid")
    advance(100)
    const expired = channel.recoverExpired()
    expect(expired[0]).toMatchObject({ status: "dead", attemptCount: 2, terminalAt: 1_220 })
    expect(channel.releaseDue()).toEqual([])
    expectCode(() => channel.complete(BOB, { requestId: "late", handoffId: "DSP-1", leaseVersion: 2, bodyMd: "late" }), "channel/lease-invalid")
  })

  it("retries explicit failures only within budget, supports cancellation and manual re-delegation", () => {
    const { channel } = setup()
    channel.requestHandoff(ALICE, { requestId: "req", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "body" })
    channel.accept(BOB, { requestId: "a1", handoffId: "DSP-1" })
    const retry = channel.fail(BOB, { requestId: "f1", handoffId: "DSP-1", leaseVersion: 1, errorCode: "TOOL_FAILED", errorMessage: "safe", retryable: true })
    expect(retry).toMatchObject({ status: "retry_wait", availableAt: 1_020 })
    channel.releaseDue(1_020)
    channel.accept(BOB, { requestId: "a2", handoffId: "DSP-1" })
    const dead = channel.fail(BOB, { requestId: "f2", handoffId: "DSP-1", leaseVersion: 2, errorCode: "TOOL_FAILED", retryable: true })
    expect(dead).toMatchObject({ status: "dead", attemptCount: 2 })
    expect(channel.fail(BOB, { requestId: "f1", handoffId: "DSP-1", leaseVersion: 1, errorCode: "TOOL_FAILED", retryable: true }).status).toBe("retry_wait")
    expectCode(() => channel.fail(BOB, { requestId: "late-fail", handoffId: "DSP-1", leaseVersion: 2, errorCode: "TOOL_FAILED", retryable: true }), "channel/lease-invalid")
    const redo = channel.retry(ALICE, { requestId: "manual-retry", handoffId: "DSP-1", bodyMd: "try again" })
    expect(redo.handoff).toMatchObject({ id: "DSP-2", status: "queued", requesterId: ALICE.memberId, assigneeId: BOB.memberId })
    expect(redo.message.bodyMd).toBe("try again")
    const canceled = channel.cancel(ALICE, { requestId: "cancel", handoffId: "DSP-2" })
    expect(canceled.status).toBe("canceled")
    expectCode(() => channel.cancel(BOB, { requestId: "no", handoffId: "DSP-1" }), "channel/forbidden")
    expectCode(() => channel.cancel({ memberId: "USR-X", role: "member" }, { requestId: "x", handoffId: "DSP-2" }), "channel/forbidden")
  })

  it("never wakes on ordinary replies and rejects malformed requests", () => {
    const { db, channel } = setup()
    const m = channel.postMessage(ALICE, { requestId: "hello", channelId: "CHN-1", bodyMd: "hello" })
    channel.postMessage(BOB, { requestId: "re", channelId: "CHN-1", bodyMd: "hi", replyToMessageId: m.id })
    expect(db.read(tx => tx.outbox.since(0, 100).map(e => e.type))).toEqual(["channel/created", "channel/participant-added", "channel/participant-added", "channel/message", "channel/message"])
    expectCode(() => channel.requestHandoff(ALICE, { requestId: "self", channelId: "CHN-1", assigneeId: ALICE.memberId, bodyMd: "x" }), "channel/invalid-request")
    expectCode(() => channel.requestHandoff(ALICE, { requestId: "obs", channelId: "CHN-1", assigneeId: EVE.memberId, bodyMd: "x" }), "channel/invalid-request")
    expectCode(() => channel.requestHandoff({ memberId: "USR-X", role: "member" }, { requestId: "x", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "x" }), "channel/forbidden")
    expectCode(() => channel.requestHandoff(ALICE, { requestId: "bad", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "x", maxAttempts: 0 }), "channel/invalid-request")
    expectCode(() => channel.fail(BOB, { requestId: "nf", handoffId: "DSP-404", leaseVersion: 1, errorCode: "X", retryable: true }), "handoff/not-found")
  })
})

describe("Agent Channel pause and request budget governance", () => {
  it("pauses new handoffs and claiming while letting in-flight leases finish and due retries wait for resume", () => {
    const { db, channel, advance } = setup()
    channel.requestHandoff(ALICE, { requestId: "r-work", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "in flight work" })
    channel.requestHandoff(ALICE, { requestId: "r-queued", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "queued work" })
    channel.requestHandoff(ALICE, { requestId: "r-retry", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "retry work" })
    channel.accept(BOB, { requestId: "a-work", handoffId: "DSP-1" })
    channel.accept(BOB, { requestId: "a-retry", handoffId: "DSP-3" })
    expect(channel.fail(BOB, { requestId: "f-retry", handoffId: "DSP-3", leaseVersion: 1, errorCode: "TRANSIENT", retryable: true })).toMatchObject({ status: "retry_wait", availableAt: 1_020 })
    expectCode(() => channel.pauseChannel(BOB, "CHN-1"), "channel/forbidden")
    expect(channel.pauseChannel(ALICE, "CHN-1")).toMatchObject({ pausedAt: 1_000 })
    expect(channel.pauseChannel(ALICE, "CHN-1").pausedAt).toBe(1_000)
    expect(channel.inbox(BOB)).toEqual([])
    expectCode(() => channel.accept(BOB, { requestId: "a-queued-paused", handoffId: "DSP-2" }), "channel/paused")
    expectCode(() => channel.requestHandoff(ALICE, { requestId: "r-paused", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "must not queue" }), "channel/paused")
    // Ordinary messaging stays available while work dispatch is stopped.
    expect(channel.postMessage(ALICE, { requestId: "m-paused", channelId: "CHN-1", bodyMd: "human note while paused" }).bodyMd).toBe("human note while paused")
    advance(5)
    expect(channel.heartbeat(BOB, "DSP-1", 1).leaseExpiresAt).toBe(1_105)
    expect(channel.complete(BOB, { requestId: "c-work", handoffId: "DSP-1", leaseVersion: 1, bodyMd: "finished during pause" }).handoff.status).toBe("completed")
    advance(15)
    expect(channel.releaseDue()).toEqual([])
    expect(channel.getHandoff(ALICE, "DSP-3").status).toBe("retry_wait")
    expect(channel.inbox(BOB)).toEqual([])
    const resumed = channel.resumeChannel(ALICE, "CHN-1")
    expect(resumed).not.toHaveProperty("pausedAt")
    expect(channel.resumeChannel(ALICE, "CHN-1")).toEqual(resumed)
    expect(channel.releaseDue().map(h => h.id)).toEqual(["DSP-3"])
    expect(channel.inbox(BOB).map(h => h.id)).toEqual(["DSP-2", "DSP-3"])
    expect(channel.accept(BOB, { requestId: "a-queued-resumed", handoffId: "DSP-2" }).status).toBe("leased")
    const events = db.read(tx => tx.outbox.since(0, 200))
    expect(events.filter(e => e.type === "channel/paused")).toHaveLength(1)
    expect(events.filter(e => e.type === "channel/resumed")).toHaveLength(1)
    expect(JSON.stringify(events.filter(e => e.type.startsWith("channel/paused") || e.type.startsWith("channel/resumed")))).not.toContain("human note")
  })

  it("enforces a sliding-window creation budget for requests and manual retries", () => {
    const env = host()
    const channel = env.channel.createChannel(ALICE, { requestId: "limited", name: "limited", policy: { leaseMs: 100, maxAttempts: 1, retryBaseMs: 20, maxRequestsPerWindow: 1, requestWindowMs: 100 } })
    env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
    const first = env.channel.requestHandoff(ALICE, { requestId: "r1", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "first" })
    expect(env.channel.requestHandoff(ALICE, { requestId: "r1", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "idempotent replay" }).handoff).toEqual(first.handoff)
    expectCode(() => env.channel.requestHandoff(ALICE, { requestId: "r2", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "second too soon" }), "channel/rate-limited")
    env.channel.accept(BOB, { requestId: "a1", handoffId: first.handoff.id })
    expect(env.channel.fail(BOB, { requestId: "f1", handoffId: first.handoff.id, leaseVersion: 1, errorCode: "NOPE", retryable: false }).status).toBe("failed")
    // Manual retry creates a fresh handoff and counts against the same budget.
    expectCode(() => env.channel.retry(ALICE, { requestId: "retry-too-soon", handoffId: first.handoff.id }), "channel/rate-limited")
    env.advance(99)
    expectCode(() => env.channel.requestHandoff(ALICE, { requestId: "r-still-limited", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "still inside window" }), "channel/rate-limited")
    env.advance(1)
    const retried = env.channel.retry(ALICE, { requestId: "retry-after-window", handoffId: first.handoff.id })
    expect(retried.handoff).toMatchObject({ status: "queued", attemptCount: 0, maxAttempts: 1 })
    expectCode(() => env.channel.createChannel(ALICE, { requestId: "bad-policy-only-cap", name: "bad", policy: { maxRequestsPerWindow: 2 } }), "channel/invalid-request")
    expectCode(() => env.channel.createChannel(ALICE, { requestId: "bad-policy-zero-window", name: "bad", policy: { maxRequestsPerWindow: 2, requestWindowMs: 0 } }), "channel/invalid-request")
    env.db.close()
  })
})

describe("Agent Channel request depth and explicit usage budgets", () => {
  it("tracks causal root/depth, blocks excessive nesting and lets retries keep their chain", () => {
    const env = host()
    const channel = env.channel.createChannel(ALICE, { requestId: "depth", name: "depth", policy: { leaseMs: 100, maxAttempts: 2, retryBaseMs: 20, maxRequestDepth: 2 } })
    env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
    const root = env.channel.requestHandoff(ALICE, { requestId: "root", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "root task" })
    expect(root.handoff).toMatchObject({ rootRequestMessageId: root.message.id, chainDepth: 1 })
    expect(root.message).not.toHaveProperty("replyToMessageId")
    env.channel.accept(BOB, { requestId: "a-root", handoffId: root.handoff.id })
    const rootResult = env.channel.complete(BOB, { requestId: "c-root", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "root result" })
    expect(rootResult.message).toMatchObject({ kind: "result", replyToMessageId: root.message.id, requestMessageId: root.message.id })
    const nested = env.channel.requestHandoff(ALICE, { requestId: "nested", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "follow-up", replyToMessageId: rootResult.message.id })
    expect(nested.message).toMatchObject({ kind: "request", replyToMessageId: rootResult.message.id, requestMessageId: root.message.id })
    expect(nested.handoff).toMatchObject({ rootRequestMessageId: root.message.id, chainDepth: 2 })
    env.channel.accept(BOB, { requestId: "a-nested", handoffId: nested.handoff.id })
    const nestedResult = env.channel.complete(BOB, { requestId: "c-nested", handoffId: nested.handoff.id, leaseVersion: 1, bodyMd: "nested result" })
    expect(nestedResult.message).toMatchObject({ replyToMessageId: nested.message.id, requestMessageId: root.message.id })
    const seqBefore = env.db.read(tx => tx.channelMessages.maxSeq(channel.id))
    expectCode(() => env.channel.requestHandoff(ALICE, { requestId: "too-deep", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "depth 3", replyToMessageId: nestedResult.message.id }), "channel/depth-exceeded")
    expect(env.db.read(tx => tx.channelMessages.maxSeq(channel.id))).toBe(seqBefore)
    expect(env.channel.listHandoffs(ALICE, channel.id)).toHaveLength(2)
    // A request replying to an ordinary message with no prior handoff starts a new chain at depth 1.
    const chat = env.channel.postMessage(ALICE, { requestId: "chat", channelId: channel.id, bodyMd: "ordinary context" })
    const fresh = env.channel.requestHandoff(ALICE, { requestId: "fresh", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "new root", replyToMessageId: chat.id })
    expect(fresh.handoff).toMatchObject({ rootRequestMessageId: fresh.message.id, chainDepth: 1 })
    expect(fresh.message).toMatchObject({ replyToMessageId: chat.id })
    expect(fresh.message).not.toHaveProperty("requestMessageId")
    env.db.close()
  })

  it("charges reported usage per attempt, enforces completion accounting and stops follow-up/queued/retry work when exhausted", () => {
    const env = host()
    const channel = env.channel.createChannel(ALICE, { requestId: "budget", name: "budget", policy: { leaseMs: 100, maxAttempts: 2, retryBaseMs: 20, maxTokensPerChain: 100, maxToolCallsPerChain: 2 } })
    env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
    const root = env.channel.requestHandoff(ALICE, { requestId: "root", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "root work" })
    env.channel.accept(BOB, { requestId: "a1", handoffId: root.handoff.id })
    expectCode(() => env.channel.complete(BOB, { requestId: "missing-usage", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "must not settle" }), "channel/usage-required")
    expectCode(() => env.channel.complete(BOB, { requestId: "negative-usage", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "x", usage: { tokenUnits: -1, toolCalls: 0 } }), "channel/invalid-request")
    expect(env.channel.listUsage(ALICE, channel.id)).toEqual([])
    const first = env.channel.complete(BOB, { requestId: "c1", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "first result", usage: { tokenUnits: 60, toolCalls: 1, source: "unit-test" } })
    expect(env.channel.listUsage(ALICE, channel.id)).toEqual([expect.objectContaining({ handoffId: root.handoff.id, attemptCount: 1, rootRequestMessageId: root.message.id, tokenUnits: 60, toolCalls: 1, source: "unit-test" })])
    const follow = env.channel.requestHandoff(ALICE, { requestId: "follow", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "follow-up", replyToMessageId: first.message.id })
    const sibling = env.channel.requestHandoff(ALICE, { requestId: "sibling", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "queued before exhaustion", replyToMessageId: first.message.id })
    env.channel.accept(BOB, { requestId: "a-follow", handoffId: follow.handoff.id })
    const second = env.channel.complete(BOB, { requestId: "c-follow", handoffId: follow.handoff.id, leaseVersion: 1, bodyMd: "second result", usage: { tokenUnits: 50, toolCalls: 1, source: "unit-test" } })
    expect(env.channel.listUsage(ALICE, channel.id).map(u => [u.tokenUnits, u.toolCalls])).toEqual([[60, 1], [50, 1]])
    const events = env.db.read(tx => tx.outbox.since(0, 200))
    expect(events.find(e => e.type === "channel/budget-exhausted")?.payload).toMatchObject({ channelId: channel.id, rootRequestMessageId: root.message.id, tokenUnits: 110, toolCalls: 2, maxTokensPerChain: 100, maxToolCallsPerChain: 2 })
    expect(JSON.stringify(events.filter(e => e.type === "channel/budget-exhausted"))).not.toContain("second result")
    expectCode(() => env.channel.requestHandoff(ALICE, { requestId: "over-budget", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "must be blocked", replyToMessageId: second.message.id }), "channel/budget-exhausted")
    expectCode(() => env.channel.accept(BOB, { requestId: "a-sibling", handoffId: sibling.handoff.id }), "channel/budget-exhausted")
    expect(env.channel.getHandoff(ALICE, sibling.handoff.id)).toMatchObject({ status: "queued", attemptCount: 0 })
    // A failed attempt can explicitly charge partial usage; manual retry then refuses an exhausted chain.
    const other = env.channel.createChannel(ALICE, { requestId: "budget-fail", name: "budget-fail", policy: { leaseMs: 100, maxAttempts: 2, retryBaseMs: 20, maxTokensPerChain: 50 } })
    env.channel.addParticipant(ALICE, other.id, BOB.memberId, "worker")
    const failedRoot = env.channel.requestHandoff(ALICE, { requestId: "fail-root", channelId: other.id, assigneeId: BOB.memberId, bodyMd: "run then fail" })
    env.channel.accept(BOB, { requestId: "a-other", handoffId: failedRoot.handoff.id })
    const failed = env.channel.fail(BOB, { requestId: "f-other", handoffId: failedRoot.handoff.id, leaseVersion: 1, errorCode: "MODEL_FAILED", retryable: false, usage: { tokenUnits: 50, toolCalls: 1, source: "unit-failure" } })
    expect(failed.status).toBe("failed")
    expect(env.channel.listUsage(ALICE, other.id)).toEqual([expect.objectContaining({ handoffId: failedRoot.handoff.id, attemptCount: 1, tokenUnits: 50, toolCalls: 1, source: "unit-failure" })])
    expectCode(() => env.channel.retry(ALICE, { requestId: "manual-retry-exhausted", handoffId: failedRoot.handoff.id }), "channel/budget-exhausted")
    env.db.close()
  })
  it("accounts explicit micro-USD cost separately and enforces the chain cost budget", () => {
    const env = host()
    const channel = env.channel.createChannel(ALICE, { requestId: "cost-budget", name: "cost-budget", policy: { leaseMs: 100, maxAttempts: 2, retryBaseMs: 20, maxCostMicrosPerChain: 500 } })
    env.channel.addParticipant(ALICE, channel.id, BOB.memberId, "worker")
    const root = env.channel.requestHandoff(ALICE, { requestId: "cost-root", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "paid task" })
    env.channel.accept(BOB, { requestId: "a-cost", handoffId: root.handoff.id })
    expectCode(() => env.channel.complete(BOB, { requestId: "no-cost", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "x", usage: { tokenUnits: 10, toolCalls: 0, source: "costless" } }), "channel/usage-required")
    expectCode(() => env.channel.complete(BOB, { requestId: "neg-cost", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "x", usage: { costMicros: -1 } }), "channel/invalid-request")
    const done = env.channel.complete(BOB, { requestId: "c-cost", handoffId: root.handoff.id, leaseVersion: 1, bodyMd: "paid result", usage: { tokenUnits: 10, toolCalls: 0, costMicros: 700, source: "opencode-test-cost" } })
    expect(env.channel.listUsage(ALICE, channel.id)).toEqual([expect.objectContaining({ handoffId: root.handoff.id, tokenUnits: 10, toolCalls: 0, costMicros: 700, source: "opencode-test-cost" })])
    const event = env.db.read(tx => tx.outbox.since(0, 200)).find(e => e.type === "channel/budget-exhausted")
    expect(event?.payload).toMatchObject({ handoffId: root.handoff.id, costMicros: 700, maxCostMicrosPerChain: 500 })
    expect(JSON.stringify(event)).not.toContain("paid result")
    expectCode(() => env.channel.requestHandoff(ALICE, { requestId: "over-cost", channelId: channel.id, assigneeId: BOB.memberId, bodyMd: "blocked", replyToMessageId: done.message.id }), "channel/budget-exhausted")
    env.db.close()
  })
})

describe("channel authorization vocabulary", () => {
  it("gate actions differ by role but deliberately ignore member kind", () => {
    const allow = (role: "owner" | "admin" | "member" | "viewer", action: AuthorizationAction) => decide({ role, action }).allowed
    expect(allow("viewer", "channel.read")).toBe(true)
    expect(allow("viewer", "channel.post")).toBe(false)
    expect(allow("viewer", "channel.manage")).toBe(false)
    expect(allow("member", "channel.post")).toBe(true)
    expect(allow("member", "channel.manage")).toBe(true)
  })
})

describe("Agent Channel optional project references (AC-09)", () => {
  it("promotes a request message atomically into a new Issue, stores only its id, and never syncs task status", async () => {
    const { db, channel } = setup()
    const { handoff, message } = channel.requestHandoff(ALICE, { requestId: "req-promote", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "Investigate export failures\nDetails from the peer" })
    expect(channel.getHandoff(ALICE, handoff.id)).not.toHaveProperty("linkedIssueId")
    expectCode(() => channel.promoteToIssue(BOB, { requestId: "bad", handoffId: handoff.id }), "channel/forbidden")
    const promoted = channel.promoteToIssue(ALICE, { requestId: "promote-1", handoffId: handoff.id, issueType: "bug", priority: "p1" })
    expect(promoted.issue).toMatchObject({ id: "ISS-1", title: "Investigate export failures", issueType: "bug", priority: "p1", status: "todo", md: "Investigate export failures\nDetails from the peer" })
    expect(promoted.handoff).toMatchObject({ id: handoff.id, status: "queued", attemptCount: 0, linkedIssueId: "ISS-1" })
    expect(channel.promoteToIssue(ALICE, { requestId: "promote-1", handoffId: handoff.id, title: "ignored replay" }).issue.id).toBe("ISS-1")
    expect(db.read(tx => tx.comments.list("issue", "ISS-1"))).toEqual([])
    channel.accept(BOB, { requestId: "accept-prom", handoffId: handoff.id })
    channel.complete(BOB, { requestId: "complete-prom", handoffId: handoff.id, leaseVersion: 1, bodyMd: "finished" })
    expect(db.read(tx => tx.issues.get("ISS-1")?.status)).toBe("todo")
    expect(channel.getHandoff(ALICE, handoff.id)).toMatchObject({ status: "completed", linkedIssueId: "ISS-1" })
    expect(channel.getHandoff(ALICE, handoff.id).requestMessageId).toBe(message.id)
    const outbox = db.read(tx => tx.outbox.since(0, 100))
    const linked = outbox.filter(e => e.type === "handoff/reference-linked")
    expect(linked).toHaveLength(1)
    expect(JSON.stringify(linked)).not.toContain("Investigate export failures")
  })

  it("links an existing Issue and Document explicitly without copying their content or changing either lifecycle", async () => {
    const { db, channel } = setup()
    const first = channel.requestHandoff(ALICE, { requestId: "r-ref", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "Peer request text only" })
    const promoted = channel.promoteToIssue(ALICE, { requestId: "promote-second", handoffId: first.handoff.id })
    const { createDocument } = await import("@matter/document")
    const actor = { kind: "member" as const, actorId: ALICE.memberId, workspaceId: "WS-1" }
    const doc = createDocument(db, actor, { requestId: "doc-1", kind: "doc", source: "matter", title: "Peer notes", md: "Doc original body" }, { now: () => 1_000 })
    const second = channel.requestHandoff(ALICE, { requestId: "r-link", channelId: "CHN-1", assigneeId: BOB.memberId, bodyMd: "Link existing work" })
    expectCode(() => channel.linkIssue(BOB, second.handoff.id, promoted.issue.id), "channel/forbidden")
    const linkedIssue = channel.linkIssue(ALICE, second.handoff.id, promoted.issue.id)
    expect(linkedIssue).toMatchObject({ linkedIssueId: promoted.issue.id, status: "queued" })
    expect(linkedIssue).not.toHaveProperty("linkedDocumentId")
    const linkedDoc = channel.linkDocument(ALICE, second.handoff.id, doc.id)
    expect(linkedDoc).toMatchObject({ linkedIssueId: promoted.issue.id, linkedDocumentId: doc.id, status: "queued" })
    expect(db.read(tx => tx.issues.get(promoted.issue.id)?.md)).toBe("Peer request text only")
    expect(db.read(tx => tx.documents.get(doc.id)?.md)).toBe("Doc original body")
    expect(db.read(tx => tx.documents.get(doc.id)?.title)).toBe("Peer notes")
    expectCode(() => channel.linkIssue(ALICE, second.handoff.id, "ISS-404"), "channel/not-found")
    expectCode(() => channel.linkDocument(ALICE, second.handoff.id, "DOC-404"), "channel/not-found")
    expectCode(() => channel.linkDocument({ ...ALICE, role: "viewer" }, second.handoff.id, doc.id), "channel/forbidden")
  })

  it("runtime updatePolicy accepts and atomically clears the complete lease, retry, throttle, chain-budget and webhook policy", () => {
    const env = host()
    const created = env.channel.createChannel(ALICE, { requestId: "full-runtime-policy", name: "Full Runtime Policy" })
    const updated = env.channel.updatePolicy(ALICE, { channelId: created.id, policy: {
      leaseMs: 123_456, maxAttempts: 5, retryBaseMs: 12_345, retryCapMs: 654_321,
      maxRequestsPerWindow: 7, requestWindowMs: 60_000, maxRequestDepth: 9, maxTokensPerChain: 88_000, maxToolCallsPerChain: 11, maxCostMicrosPerChain: 5_000, webhookFailureThreshold: 4, webhookReplayCooldownMs: 0, webhookMaxReplays: 0, webhookProbeIntervalMs: 2_500, webhookProbeMaxIntervalMs: 40_000, webhookProbeJitterPercent: 35,
    } })
    expect(JSON.parse(updated.policyJson)).toEqual({
      leaseMs: 123_456, maxAttempts: 5, retryBaseMs: 12_345, retryCapMs: 654_321,
      maxRequestsPerWindow: 7, requestWindowMs: 60_000, maxRequestDepth: 9, maxTokensPerChain: 88_000, maxToolCallsPerChain: 11, maxCostMicrosPerChain: 5_000,
      webhookFailureThreshold: 4, webhookReplayCooldownMs: 0, webhookMaxReplays: 0, webhookProbeIntervalMs: 2_500, webhookProbeMaxIntervalMs: 40_000, webhookProbeJitterPercent: 35,
    })
    expect(env.channel.listChannels(ALICE).find(channel => channel.id === created.id)?.policyJson).toBe(updated.policyJson)
    expect(env.channel.getChannel(ALICE, created.id).channel.policyJson).toBe(updated.policyJson)
    expect(JSON.parse(updated.policyJson)).toMatchObject({ maxCostMicrosPerChain: 5_000, webhookProbeJitterPercent: 35 })
    // Clearing optional runtime limits/throttle while setting valid explicit defaults removes those keys; required four stay positive.
    const cleared = env.channel.updatePolicy(ALICE, { channelId: created.id, policy: {
      maxRequestsPerWindow: null, requestWindowMs: null, maxRequestDepth: null, maxTokensPerChain: null, maxToolCallsPerChain: null, maxCostMicrosPerChain: null,
      webhookProbeMaxIntervalMs: 90_000, webhookProbeJitterPercent: null,
    } })
    expect(JSON.parse(cleared.policyJson)).toMatchObject({ leaseMs: 123_456, maxAttempts: 5, retryBaseMs: 12_345, retryCapMs: 654_321, webhookFailureThreshold: 4, webhookReplayCooldownMs: 0, webhookMaxReplays: 0, webhookProbeIntervalMs: 2_500, webhookProbeMaxIntervalMs: 90_000, webhookProbeJitterPercent: 20 })
    for (const key of ["maxRequestsPerWindow", "requestWindowMs", "maxRequestDepth", "maxTokensPerChain", "maxToolCallsPerChain", "maxCostMicrosPerChain"]) expect(JSON.parse(cleared.policyJson)).not.toHaveProperty(key)
    // A half-supplied throttle pair or out-of-range values is rejected without mutating the persisted policy.
    expectCode(() => env.channel.updatePolicy(ALICE, { channelId: created.id, policy: { maxRequestsPerWindow: 2 } }), "channel/invalid-request")
    expectCode(() => env.channel.updatePolicy(ALICE, { channelId: created.id, policy: { maxRequestsPerWindow: 2, requestWindowMs: null } as never }), "channel/invalid-request")
    expectCode(() => env.channel.updatePolicy(ALICE, { channelId: created.id, policy: { maxCostMicrosPerChain: 0 } }), "channel/invalid-request")
    expectCode(() => env.channel.updatePolicy(ALICE, { channelId: created.id, policy: { webhookProbeJitterPercent: 101 } }), "channel/invalid-request")
    expect(env.channel.getChannel(ALICE, created.id).channel.policyJson).toBe(cleared.policyJson)
    env.db.close()
  })
})
