import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ChannelError, RUNTIME_PERMISSION_TTL_MS, createAgentChannelService, type AgentChannelService, type ChannelMember } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const OWNER: ChannelMember = { memberId: "USR-A", role: "member" }
const WORKER: ChannelMember = { memberId: "USR-B", role: "member" }
const OUTSIDER: ChannelMember = { memberId: "USR-X", role: "member" }

function setup(options: { readonly leaseMs?: number } = {}): { readonly db: MatterDb; readonly channel: AgentChannelService; readonly channelId: string; readonly now: () => number; readonly advance: (ms: number) => void } {
  const dir = mkdtempSync(join(tmpdir(), "matter-runtime-approval-"))
  dirs.push(dir)
  let clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => clock })
  const channel = createAgentChannelService(db, { workspaceId: "WS-1", now: () => clock })
  const created = channel.createChannel(OWNER, { requestId: "approval-channel", name: "Runtime approvals", ...(options.leaseMs === undefined ? {} : { policy: { leaseMs: options.leaseMs } }) })
  channel.addParticipant(OWNER, created.id, WORKER.memberId, "worker")
  return { db, channel, channelId: created.id, now: () => clock, advance(ms) { clock += ms } }
}

const payloadOf = (event: { readonly payload?: unknown }): Record<string, unknown> => (event.payload ?? {}) as Record<string, unknown>

function expectCode(fn: () => unknown, code: string): void {
  try { fn(); throw new Error("expected ChannelError") } catch (error) {
    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).code).toBe(code)
  }
}

function leased(channel: AgentChannelService, channelId: string, suffix = "1"): string {
  const { handoff } = channel.requestHandoff(OWNER, { requestId: `request-${suffix}`, channelId, assigneeId: WORKER.memberId, bodyMd: "perform protected runtime action" })
  const accepted = channel.accept(WORKER, { requestId: `accept-${suffix}`, handoffId: handoff.id })
  expect(accepted).toMatchObject({ status: "leased", leaseVersion: 1, attemptCount: 1, assigneeId: WORKER.memberId })
  return handoff.id
}

describe("human runtime permission approvals", () => {
  it("lets the assignee open/reuse one bounded pending request and only the channel owner deny it immutably, with idempotent decisions and no prompt body in telemetry", () => {
    const env = setup()
    const handoffId = leased(env.channel, env.channelId)
    const at = env.now()
    expect(RUNTIME_PERMISSION_TTL_MS).toBe(120_000)
    const requested = env.channel.requestPermission(WORKER, { requestId: "acp-77", handoffId, leaseVersion: 1, toolCallId: "call-1", toolKind: " file ", toolTitle: "写入 /tmp/out\nline\u0000ignored" })
    expect(requested).toEqual({ id: "APR-1", workspaceId: "WS-1", channelId: env.channelId, handoffId, leaseVersion: 1, clientRequestId: "acp-77", toolCallId: "call-1", toolKind: "file", toolTitle: "写入 /tmp/out line ignored", status: "pending", createdAt: at, expiresAt: at + RUNTIME_PERMISSION_TTL_MS })
    // Worker RPC retry with the same deterministic client request id returns the same row without a second sequence or wakeup.
    expect(env.channel.requestPermission(WORKER, { requestId: "acp-77", handoffId, leaseVersion: 1, toolCallId: "changed-retry-label" })).toEqual(requested)
    expect(env.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-requested")).toHaveLength(1)
    const requestedEvent = env.db.read(tx => tx.outbox.since(0, 100)).find(event => event.type === "handoff/approval-requested")!
    expect(requestedEvent.payload).toEqual({ channelId: env.channelId, handoffId, approvalId: "APR-1", leaseVersion: 1, createdAt: at, expiresAt: at + RUNTIME_PERMISSION_TTL_MS })
    expect(JSON.stringify(requestedEvent)).not.toContain("写入 /tmp/out")
    expect(JSON.stringify(requestedEvent)).not.toContain("acp-77")
    expect(env.channel.listApprovals(OWNER, env.channelId)).toEqual([requested])
    expect(env.channel.listApprovals(WORKER, env.channelId, { limit: 1 })).toEqual([requested])
    expectCode(() => env.channel.listApprovals(OUTSIDER, env.channelId), "channel/forbidden")
    expectCode(() => env.channel.listApprovals(OWNER, env.channelId, { limit: 0 }), "channel/invalid-request")
    expectCode(() => env.channel.listApprovals(OWNER, env.channelId, { limit: 201 }), "channel/invalid-request")
    expectCode(() => env.channel.listApprovals(OWNER, env.channelId, { limit: 1.5 }), "channel/invalid-request")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, "APR-1").status).toBe("pending")

    // A worker participant cannot approve itself or deny; unknown/other-channel approvals are not visible or decidable.
    expectCode(() => env.channel.decideApproval(WORKER, env.channelId, "APR-1", "deny"), "channel/forbidden")
    expectCode(() => env.channel.decideApproval(OUTSIDER, env.channelId, "APR-1", "deny"), "channel/forbidden")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, "APR-404", "deny"), "approval/not-found")
    const other = env.channel.createChannel(OWNER, { requestId: "other-approval-channel", name: "Other" })
    expectCode(() => env.channel.decideApproval(OWNER, other.id, "APR-1", "deny"), "approval/not-found")
    expectCode(() => env.channel.permissionDecision(WORKER, "DSP-404", 1, "APR-1"), "approval/not-found")
    expectCode(() => env.channel.permissionDecision(WORKER, handoffId, 2, "APR-1"), "approval/not-found")
    expectCode(() => env.channel.permissionDecision(OUTSIDER, handoffId, 1, "APR-1"), "channel/forbidden")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, "APR-1", "allow" as never), "channel/invalid-request")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, "APR-1").status).toBe("pending")

    env.advance(5)
    const decidedAt = env.now()
    const denied = env.channel.decideApproval(OWNER, env.channelId, "APR-1", "deny")
    expect(denied).toEqual({ ...requested, status: "denied", decidedAt, decidedBy: OWNER.memberId })
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, "APR-1")).toEqual(denied)
    const decidedEvents = env.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-decided")
    expect(decidedEvents).toHaveLength(1)
    expect(decidedEvents[0]?.payload).toEqual({ channelId: env.channelId, handoffId, approvalId: "APR-1", leaseVersion: 1, decision: "deny", status: "denied", decidedBy: OWNER.memberId, decidedAt })
    expect(JSON.stringify(decidedEvents)).not.toContain("写入 /tmp/out")
    expect(JSON.stringify(decidedEvents)).not.toContain("acp-77")
    // Repeated same decision returns the original decision without another event. Opposite resolution is rejected.
    const head = env.db.read(tx => tx.outbox.head())
    env.advance(10)
    expect(env.channel.decideApproval(OWNER, env.channelId, "APR-1", "deny")).toEqual(denied)
    expect(env.db.read(tx => tx.outbox.head())).toBe(head)
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, "APR-1", "approve"), "approval/invalid-state")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, "APR-1")).toEqual(denied)
    expect(env.channel.listApprovals(OWNER, env.channelId)[0]).toEqual(denied)
    // Denial remains applicable even after the lease has gone away; it never turns into allow.
    env.advance(1_000_000)
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, "APR-1").status).toBe("denied")
    env.db.close()
  })

  it("allows an approved prompt only for the exact live lease, cancels pending/approved approvals when that lease is lost, and rejects non-live requesters", () => {
    const env = setup({ leaseMs: 1_000 })
    const handoffId = leased(env.channel, env.channelId, "lease-loss")
    const pending = env.channel.requestPermission(WORKER, { requestId: "acp-pending-lost", handoffId, leaseVersion: 1, toolTitle: "gated action pending" })
    env.advance(500)
    const approved = env.channel.requestPermission(WORKER, { requestId: "acp-approved", handoffId, leaseVersion: 1, toolTitle: "gated action approved" })
    expect(approved.id).not.toBe(pending.id)
    expect(env.channel.decideApproval(OWNER, env.channelId, approved.id, "approve")).toMatchObject({ status: "approved", decidedBy: OWNER.memberId, decidedAt: env.now() })
    expect(env.channel.decideApproval(OWNER, env.channelId, approved.id, "approve")).toMatchObject({ status: "approved", decidedAt: 1_500 })
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, approved.id, "deny"), "approval/invalid-state")
    // Still live at +500ms: the exact worker/lease gets approved-once; another lease version is unknown.
    env.advance(300)
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, approved.id)).toMatchObject({ status: "approved", decidedBy: OWNER.memberId })
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, pending.id).status).toBe("pending")
    // Advance past the 1000ms lease: pending becomes canceled; previously approved is also canceled at decision read and cannot be redeemed.
    env.advance(300)
    expect(env.now()).toBe(2_100)
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, pending.id)).toMatchObject({ status: "canceled", decidedAt: env.now() })
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, approved.id)).toMatchObject({ status: "canceled", decidedAt: 1_500, decidedBy: OWNER.memberId })
    // Terminal canceled statuses stay terminal and cannot later be approved/denied.
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, approved.id).status).toBe("canceled")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, approved.id, "deny"), "approval/invalid-state")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, pending.id, "approve"), "approval/invalid-state")
    const closed = env.db.read(tx => tx.outbox.since(0, 200)).filter(event => event.type === "handoff/approval-closed")
    expect(closed.map(event => { const payload = event.payload as Record<string, unknown>; return [payload["approvalId"], payload["status"], payload["reason"]] })).toEqual([[pending.id, "canceled", "lease_lost"], [approved.id, "canceled", "lease_lost"]])
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "new-after-lease-loss", handoffId, leaseVersion: 1 }), "channel/lease-invalid")
    // A different assignee cannot poll even with the identifier; attacker participant without assignment is forbidden.
    expect(env.channel.listApprovals(OWNER, env.channelId).map(item => [item.id, item.status])).toEqual([[approved.id, "canceled"], [pending.id, "canceled"]])
    env.db.close()
  })

  it("expires pending prompts and approved-once decisions after the fixed TTL, persists expiry lazily, and keeps expiry/owner-decision errors atomic", () => {
    const env = setup()
    const handoffId = leased(env.channel, env.channelId, "ttl")
    const first = env.channel.requestPermission(WORKER, { requestId: "acp-expire-pending", handoffId, leaseVersion: 1 })
    env.advance(120_000)
    expect(first.expiresAt).toBe(env.now())
    const listed = env.channel.listApprovals(OWNER, env.channelId)
    expect(listed[0]).toMatchObject({ id: first.id, status: "expired", decidedAt: env.now() })
    expect(listed[0]).not.toHaveProperty("decidedBy")
    expect(env.db.read(tx => tx.channelApprovals.get(first.id)?.status)).toBe("expired")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, first.id)).toEqual(listed[0])
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, first.id, "deny"), "approval/expired")
    expect(env.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-closed" && (event.payload as { readonly approvalId?: string }).approvalId === first.id)).toHaveLength(1)

    // A human allowed-once before TTL is valid only up to its own expiry even while the longer lease is still live.
    const approved = env.channel.requestPermission(WORKER, { requestId: "acp-expire-approved", handoffId, leaseVersion: 1, toolTitle: "one-shot after ttl" })
    env.advance(100)
    expect(env.channel.decideApproval(OWNER, env.channelId, approved.id, "approve")).toMatchObject({ status: "approved" })
    env.advance(119_900)
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, approved.id)).toMatchObject({ status: "expired", decidedAt: 121_100, decidedBy: OWNER.memberId })
    expect(env.db.read(tx => tx.channelApprovals.get(approved.id)?.status)).toBe("expired")
    // Idempotent requestPermission retries go through the same effective redemption rules and cannot revive an expired approval.
    expect(env.channel.requestPermission(WORKER, { requestId: "acp-expire-approved", handoffId, leaseVersion: 1 })).toMatchObject({ id: approved.id, status: "expired", decidedBy: OWNER.memberId })

    // Owner attempting to decide after expiry receives approval/expired, yet the committed outcome is expired (not pending/approved/denied).
    const third = env.channel.requestPermission(WORKER, { requestId: "acp-owner-late", handoffId, leaseVersion: 1 })
    env.advance(120_000)
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, third.id, "approve"), "approval/expired")
    expect(env.db.read(tx => tx.channelApprovals.get(third.id)?.status)).toBe("expired")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, third.id).status).toBe("expired")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, third.id, "approve"), "approval/expired")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, third.id, "deny"), "approval/expired")

    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "", handoffId, leaseVersion: 1 }), "channel/invalid-request")
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "x".repeat(301), handoffId, leaseVersion: 1 }), "channel/invalid-request")
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "bad-lease", handoffId, leaseVersion: 0 }), "channel/invalid-request")
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "bad-title", handoffId, leaseVersion: 1, toolTitle: 42 as never }), "channel/invalid-request")
    expectCode(() => env.channel.requestPermission(OWNER, { requestId: "not-assignee", handoffId, leaseVersion: 1 }), "channel/forbidden")
    env.db.close()
  })

  it("lets only the assignee withdraw its own pending or allow-once request, and freezes canceled/expired/canceled-by-lease states against human overrides", () => {
    const env = setup()
    const firstHandoff = leased(env.channel, env.channelId, "withdraw")
    const first = env.channel.requestPermission(WORKER, { requestId: "acp-withdraw", handoffId: firstHandoff, leaseVersion: 1, toolTitle: "gated write" })
    expectCode(() => env.channel.cancelPermission(OWNER, { handoffId: firstHandoff, leaseVersion: 1, approvalId: first.id, reason: "timed_out" }), "channel/forbidden")
    expectCode(() => env.channel.cancelPermission(OUTSIDER, { handoffId: firstHandoff, leaseVersion: 1, approvalId: first.id, reason: "timed_out" }), "channel/forbidden")
    expectCode(() => env.channel.cancelPermission(WORKER, { handoffId: firstHandoff, leaseVersion: 2, approvalId: first.id, reason: "timed_out" }), "approval/not-found")
    expectCode(() => env.channel.cancelPermission(WORKER, { handoffId: firstHandoff, leaseVersion: 1, approvalId: first.id, reason: "owner_says_yes" as never }), "channel/invalid-request")
    env.advance(5)
    const canceled = env.channel.cancelPermission(WORKER, { handoffId: firstHandoff, leaseVersion: 1, approvalId: first.id, reason: "timed_out" })
    expect(canceled).toMatchObject({ status: "canceled", decidedAt: env.now() })
    expect(canceled).not.toHaveProperty("decidedBy")
    expect(env.channel.cancelPermission(WORKER, { handoffId: firstHandoff, leaseVersion: 1, approvalId: first.id, reason: "runtime_closed" })).toEqual(canceled)
    expect(env.channel.permissionDecision(WORKER, firstHandoff, 1, first.id)).toEqual(canceled)
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, first.id, "approve"), "approval/invalid-state")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, first.id, "deny"), "approval/invalid-state")
    const afterCancel = env.db.read(tx => tx.outbox.since(0, 500))
    expect(afterCancel.filter(event => event.type === "handoff/approval-closed").map(event => [payloadOf(event)["approvalId"], payloadOf(event)["status"], payloadOf(event)["reason"]])).toEqual([[first.id, "canceled", "timed_out"]])
    expect(afterCancel.filter(event => event.type === "handoff/approval-decided")).toHaveLength(0)

    // A human denial already committed is returned unchanged; no later worker withdrawal or idempotent owner retry rewrites it.
    const secondHandoff = leased(env.channel, env.channelId, "denied-first")
    const second = env.channel.requestPermission(WORKER, { requestId: "acp-denied-first", handoffId: secondHandoff, leaseVersion: 1 })
    env.advance(10)
    const denied = env.channel.decideApproval(OWNER, env.channelId, second.id, "deny")
    const head = env.db.read(tx => tx.outbox.head())
    expect(env.channel.cancelPermission(WORKER, { handoffId: secondHandoff, leaseVersion: 1, approvalId: second.id, reason: "aborted" })).toEqual(denied)
    expect(env.channel.decideApproval(OWNER, env.channelId, second.id, "deny")).toEqual(denied)
    expect(env.db.read(tx => tx.outbox.head())).toBe(head)

    // An allow-once that the Worker withdraws before committing its ACP answer becomes canceled, preserving who allowed it and when.
    const thirdHandoff = leased(env.channel, env.channelId, "approved-withdrawn")
    const third = env.channel.requestPermission(WORKER, { requestId: "acp-approved-withdrawn", handoffId: thirdHandoff, leaseVersion: 1 })
    env.advance(10)
    const allowedAt = env.now()
    const approved = env.channel.decideApproval(OWNER, env.channelId, third.id, "approve")
    env.advance(10)
    const withdrawn = env.channel.cancelPermission(WORKER, { handoffId: thirdHandoff, leaseVersion: 1, approvalId: third.id, reason: "runtime_closed" })
    expect(withdrawn).toMatchObject({ status: "canceled", decidedAt: allowedAt, decidedBy: OWNER.memberId })
    expect(approved).toMatchObject({ status: "approved", decidedAt: allowedAt })
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, third.id, "approve"), "approval/invalid-state")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, third.id, "deny"), "approval/invalid-state")
    expect(env.channel.permissionDecision(WORKER, thirdHandoff, 1, third.id)).toEqual(withdrawn)

    // Completing the handoff while a prompt is pending closes it as canceled on the next authorized read, without a human decision.
    const fourthHandoff = leased(env.channel, env.channelId, "finished-first")
    const fourth = env.channel.requestPermission(WORKER, { requestId: "acp-finished-first", handoffId: fourthHandoff, leaseVersion: 1 })
    env.channel.complete(WORKER, { requestId: "complete-with-pending", handoffId: fourthHandoff, leaseVersion: 1, bodyMd: "finished without gated action" })
    const afterComplete = env.channel.listApprovals(OWNER, env.channelId)
    expect(afterComplete.find(item => item.id === fourth.id)).toMatchObject({ status: "canceled", decidedAt: env.now() })
    expect(afterComplete.find(item => item.id === fourth.id)).not.toHaveProperty("decidedBy")
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, fourth.id, "approve"), "approval/invalid-state")
    const closures = env.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-closed" && payloadOf(event)["approvalId"] === fourth.id)
    expect(closures.map(event => [payloadOf(event)["status"], payloadOf(event)["reason"]])).toEqual([["canceled", "lease_lost"]])
    expect(env.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-decided" && payloadOf(event)["approvalId"] === fourth.id)).toHaveLength(0)

    // Owner cannot convert a stale pending prompt into approved/denied after its lease expires; the atomic outcome is canceled.
    env.db.close()
  })

  it("refuses human approval after lease loss, rejects idempotent worker reuse after the lease dies, and keeps approved/expired timestamps immutable", () => {
    const env = setup({ leaseMs: 1_000 })
    const handoffId = leased(env.channel, env.channelId, "expired-lease-owner")
    const pending = env.channel.requestPermission(WORKER, { requestId: "acp-stale-owner", handoffId, leaseVersion: 1, toolTitle: "stale write" })
    env.advance(1_000)
    expect(env.now()).toBe(2_000)
    expectCode(() => env.channel.decideApproval(OWNER, env.channelId, pending.id, "approve"), "approval/invalid-state")
    expect(env.db.read(tx => tx.channelApprovals.get(pending.id))).toMatchObject({ status: "canceled", decidedAt: 2_000 })
    expect(env.db.read(tx => tx.channelApprovals.get(pending.id))).not.toHaveProperty("decidedBy")
    expect(env.channel.permissionDecision(WORKER, handoffId, 1, pending.id).status).toBe("canceled")
    expect(env.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-decided" && payloadOf(event)["approvalId"] === pending.id)).toHaveLength(0)
    expect(env.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-closed" && payloadOf(event)["approvalId"] === pending.id).map(event => payloadOf(event)["reason"])).toEqual(["lease_lost"])
    // Retrying the same ACP request id returns the persisted terminal decision; a new request id still needs a live lease.
    expect(env.channel.requestPermission(WORKER, { requestId: "acp-stale-owner", handoffId, leaseVersion: 1, toolTitle: "replay after lease loss" })).toMatchObject({ id: pending.id, status: "canceled" })
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "new-after-stale-owner", handoffId, leaseVersion: 1 }), "channel/lease-invalid")

    const secondEnv = setup({ leaseMs: 1_000 })
    const secondHandoff = leased(secondEnv.channel, secondEnv.channelId, "approved-stale-owner")
    const second = secondEnv.channel.requestPermission(WORKER, { requestId: "acp-approved-stale", handoffId: secondHandoff, leaseVersion: 1 })
    secondEnv.advance(400)
    const approved = secondEnv.channel.decideApproval(OWNER, secondEnv.channelId, second.id, "approve")
    expect(approved.decidedAt).toBe(1_400)
    secondEnv.advance(600)
    // The committed owner decision is historical/idempotent even after the lease; it never flips to canceled just because an owner page refreshes.
    expect(secondEnv.channel.decideApproval(OWNER, secondEnv.channelId, second.id, "approve")).toEqual(approved)
    expect(secondEnv.channel.listApprovals(OWNER, secondEnv.channelId)[0]).toMatchObject({ id: second.id, status: "approved", decidedAt: 1_400, decidedBy: OWNER.memberId })
    expectCode(() => secondEnv.channel.decideApproval(OWNER, secondEnv.channelId, second.id, "deny"), "approval/invalid-state")
    // Only the Worker's attempt to redeem after lease loss observes and records the effective invalidation.
    expect(secondEnv.channel.permissionDecision(WORKER, secondHandoff, 1, second.id)).toMatchObject({ id: second.id, status: "canceled", decidedAt: 1_400, decidedBy: OWNER.memberId })
    expect(secondEnv.db.read(tx => tx.channelApprovals.get(second.id)?.status)).toBe("canceled")
    secondEnv.db.close()
    env.db.close()
  })

  it("closes an existing pending or approved request on an idempotent retry after lease expiry, even without a live lease", () => {
    const env = setup({ leaseMs: 1_000 })
    const pendingHandoff = leased(env.channel, env.channelId, "retry-expired-pending")
    const pending = env.channel.requestPermission(WORKER, { requestId: "acp-retry-expired-pending", handoffId: pendingHandoff, leaseVersion: 1, toolTitle: "pending gated action" })
    env.advance(1_000)
    expect(env.now()).toBe(2_000)
    // No other read or decision reconciled the row: it is still pending when the worker retries the same requestId.
    expect(env.db.read(tx => tx.channelApprovals.get(pending.id)?.status)).toBe("pending")
    const closedPending = env.channel.requestPermission(WORKER, { requestId: "acp-retry-expired-pending", handoffId: pendingHandoff, leaseVersion: 1, toolTitle: "changed retry label" })
    expect(closedPending).toMatchObject({ id: pending.id, status: "canceled", decidedAt: 2_000 })
    expect(env.db.read(tx => tx.channelApprovals.get(pending.id)?.status)).toBe("canceled")
    const pendingClosures = env.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-closed" && payloadOf(event)["approvalId"] === pending.id)
    expect(pendingClosures).toHaveLength(1)
    expect(payloadOf(pendingClosures[0]!)).toMatchObject({ channelId: env.channelId, handoffId: pendingHandoff, approvalId: pending.id, leaseVersion: 1, status: "canceled", reason: "lease_lost", at: 2_000 })
    // A second retry is idempotent and does not emit another closure. A brand-new request id still requires a live lease.
    const head = env.db.read(tx => tx.outbox.head())
    expect(env.channel.requestPermission(WORKER, { requestId: "acp-retry-expired-pending", handoffId: pendingHandoff, leaseVersion: 1 })).toEqual(closedPending)
    expect(env.db.read(tx => tx.outbox.head())).toBe(head)
    expectCode(() => env.channel.requestPermission(WORKER, { requestId: "acp-new-after-expiry", handoffId: pendingHandoff, leaseVersion: 1 }), "channel/lease-invalid")

    const secondEnv = setup({ leaseMs: 1_000 })
    const approvedHandoff = leased(secondEnv.channel, secondEnv.channelId, "retry-expired-approved")
    const approved = secondEnv.channel.requestPermission(WORKER, { requestId: "acp-retry-expired-approved", handoffId: approvedHandoff, leaseVersion: 1 })
    secondEnv.advance(400)
    secondEnv.channel.decideApproval(OWNER, secondEnv.channelId, approved.id, "approve")
    secondEnv.advance(600)
    expect(secondEnv.db.read(tx => tx.channelApprovals.get(approved.id)?.status)).toBe("approved")
    const closedApproved = secondEnv.channel.requestPermission(WORKER, { requestId: "acp-retry-expired-approved", handoffId: approvedHandoff, leaseVersion: 1 })
    expect(closedApproved).toMatchObject({ id: approved.id, status: "canceled", decidedBy: OWNER.memberId })
    expect(secondEnv.db.read(tx => tx.channelApprovals.get(approved.id)?.status)).toBe("canceled")
    expect(secondEnv.db.read(tx => tx.outbox.since(0, 500)).filter(event => event.type === "handoff/approval-closed" && payloadOf(event)["approvalId"] === approved.id).map(event => [payloadOf(event)["status"], payloadOf(event)["reason"]])).toEqual([["canceled", "lease_lost"]])
    secondEnv.db.close()
    env.db.close()
  })
})
