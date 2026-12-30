import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { createAgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { apply, AgentChannelControllerService, AgentChannelRemoteService } from "../src/index.ts"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function invocationOf(memberId: string, role: "owner" | "admin" | "member" | "viewer", workspaceId = "WS-1", kind = "matter-member", scopes?: readonly string[]): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterChannels", method: "list", args: {} }, service: "matterChannels",
    peer: { id: `peer-${memberId}`, principal: { kind, memberId, workspaceId, role, ...(scopes === undefined ? {} : { scopes }) }, ctx: undefined as never, signal: controller.signal },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

function mounted(config: { readonly ownerMemberId?: string } = {}): { readonly ctx: Context; readonly db: MatterDb } {
  const dir = mkdtempSync(join(tmpdir(), "matter-channel-remote-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  db.transaction((tx) => {
    for (const [id, email, name, role] of [
      ["USR-1", "owner@example.com", "Owner", "owner"],
      ["USR-2", "worker@example.com", "Worker", "member"],
      ["USR-V", "viewer@example.com", "Viewer", "viewer"],
      ["LOCAL-OWNER", "local@example.com", "Local", "owner"],
    ] as const) {
      tx.users.insert({ id, email, name, status: "active", kind: "human", createdAt: 1 })
      tx.workspaces.upsertMember({ workspaceId: "WS-1", userId: id, role, at: 1 })
    }
  })
  ctx.provide("matterDb", db)
  apply(ctx, { workspaceId: "WS-1", ...config })
  return { ctx, db }
}

const as = (ctx: Context, memberId: string, role: "owner" | "admin" | "member" | "viewer", scopes?: readonly string[]): AgentChannelRemoteService =>
  ctx.extend({ invocation: invocationOf(memberId, role, "WS-1", "matter-member", scopes) }).get("matterChannels") as AgentChannelRemoteService

describe("matterChannels Remote gateway", () => {
  it("carries channel, messaging, handoff, approval, policy and webhook operations through one scoped wire contract", async () => {
    const { ctx, db } = mounted()
    expect(ctx.reflect.get("matterChannels")).toBeInstanceOf(AgentChannelRemoteService)
    const domain = createAgentChannelService(db, { workspaceId: "WS-1" })
    const ownerActor: ChannelMember = { memberId: "USR-1", role: "owner" }
    const workerActor: ChannelMember = { memberId: "USR-2", role: "member" }
    const owner = as(ctx, "USR-1", "owner")
    const worker = as(ctx, "USR-2", "member")
    const viewer = as(ctx, "USR-V", "viewer")
    const outsider = as(ctx, "USR-X", "member")

    const created = await owner.create({ requestId: "create-1", name: "Remote Gateway", purposeMd: "durable", policy: { leaseMs: 1_000, maxAttempts: 4 } })
    expect(created).toMatchObject({ id: "CHN-1", workspaceId: "WS-1", name: "Remote Gateway", purposeMd: "durable", createdBy: "USR-1", policyJson: expect.any(String) })
    expect(JSON.parse(created.policyJson)).toMatchObject({ leaseMs: 1_000, maxAttempts: 4 })
    expect(await owner.list()).toEqual([created])
    expect(await worker.list()).toEqual([])
    await expect(worker.get("CHN-1")).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    await expect(owner.create({ requestId: "create-1", name: "Remote Gateway", policy: { leaseMs: 1_000, maxAttempts: 4 } })).resolves.toEqual(created)

    expect(await owner.addParticipant({ channelId: "CHN-1", memberId: "USR-2", role: "worker" })).toMatchObject({ channelId: "CHN-1", memberId: "USR-2", role: "worker" })
    expect(await owner.addParticipant({ channelId: "CHN-1", memberId: "USR-V", role: "observer" })).toMatchObject({ role: "observer" })
    expect(await owner.setParticipantRole({ channelId: "CHN-1", memberId: "USR-V", role: "worker" })).toMatchObject({ role: "worker" })
    expect(await owner.setParticipantRole({ channelId: "CHN-1", memberId: "USR-V", role: "observer" })).toMatchObject({ role: "observer" })
    expect(await worker.list()).toEqual([created])
    await expect(outsider.get("CHN-1")).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    await expect(viewer.post({ requestId: "viewer-post", channelId: "CHN-1", bodyMd: "not allowed" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })

    const posted = await worker.post({ requestId: "post-1", channelId: "CHN-1", bodyMd: "hello through Remote" })
    expect(posted).toMatchObject({ channelId: "CHN-1", senderId: "USR-2", kind: "message", bodyMd: "hello through Remote" })
    const requested = await owner.request({ requestId: "request-1", channelId: "CHN-1", assigneeId: "USR-2", bodyMd: "inspect gateway" })
    expect(requested.handoff).toMatchObject({ id: "DSP-1", channelId: "CHN-1", assigneeId: "USR-2", status: "queued", requesterId: "USR-1" })
    expect(requested.message).toMatchObject({ senderId: "USR-1", kind: "request", bodyMd: "inspect gateway" })
    const page = await viewer.readMessages("CHN-1", { since: 0, limit: 100 })
    expect(page.messages.map(message => [message.kind, message.senderId, message.bodyMd])).toEqual([["message", "USR-2", "hello through Remote"], ["request", "USR-1", "inspect gateway"]])
    expect(page.nextSeq).toBe(2)
    expect(page.cursor).toMatchObject({ channelId: "CHN-1", memberId: "USR-V", lastReadSeq: 2, lastAckedSeq: 0 })
    expect(await owner.getHandoff("DSP-1")).toEqual(requested.handoff)
    expect(await owner.dispatcherHealth("CHN-1")).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    expect(await owner.get("CHN-1")).toMatchObject({ dispatcherHealth: { state: "unclaimed", remainingMs: 0 } })
    expect(await viewer.get("CHN-1")).not.toHaveProperty("dispatcherHealth")
    await expect(viewer.dispatcherHealth("CHN-1")).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    await expect(worker.dispatcherHealth("CHN-1")).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })

    expect(await owner.cancel({ requestId: "cancel-1", handoffId: "DSP-1" })).toMatchObject({ id: "DSP-1", status: "canceled" })
    const second = await owner.request({ requestId: "request-2", channelId: "CHN-1", assigneeId: "USR-2", bodyMd: "will fail once" })
    domain.accept(workerActor, { requestId: "domain-accept", handoffId: second.handoff.id })
    domain.fail(workerActor, { requestId: "domain-fail", handoffId: second.handoff.id, leaseVersion: 1, errorCode: "REMOTE_TEST", retryable: false })
    const retried = await owner.retry({ requestId: "retry-1", handoffId: second.handoff.id, bodyMd: "retry through gateway" })
    expect(retried.handoff).toMatchObject({ channelId: "CHN-1", status: "queued", requestMessageId: retried.message.id })
    expect(retried.message).toMatchObject({ senderId: "USR-1", kind: "request", bodyMd: "retry through gateway" })

    domain.accept(workerActor, { requestId: "domain-accept-2", handoffId: retried.handoff.id })
    const approval = domain.requestPermission(workerActor, { requestId: "77", handoffId: retried.handoff.id, leaseVersion: 1, toolCallId: "call-1", toolKind: "execute", toolTitle: "protected command" })
    expect(await owner.listApprovals("CHN-1")).toEqual([approval])
    await expect(worker.decideApproval({ channelId: "CHN-1", approvalId: approval.id, decision: "approve" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    expect(await owner.decideApproval({ channelId: "CHN-1", approvalId: approval.id, decision: "approve" })).toMatchObject({ id: approval.id, status: "approved", decidedBy: "USR-1" })
    expect(await owner.decideApproval({ channelId: "CHN-1", approvalId: approval.id, decision: "approve" })).toMatchObject({ status: "approved", decidedAt: expect.any(Number) })

    const requestWindows = [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 5, windowMs: 60_000 }]
    const updatedPolicy = await owner.updatePolicy({ channelId: "CHN-1", policy: { leaseMs: 2_000, maxRequestsPerWindow: 2, requestWindowMs: 60_000, requestWindows } })
    expect(JSON.parse(updatedPolicy.policyJson)).toMatchObject({ leaseMs: 2_000, maxAttempts: 4, maxRequestsPerWindow: 2, requestWindowMs: 60_000, requestWindows })
    await expect(owner.updatePolicy({ channelId: "CHN-1", policy: { requestWindows: [{ name: "burst", maxRequests: 0, windowMs: 1_000 }] } })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/invalid-request" } })
    expect((await owner.get("CHN-1")).channel.policyJson).toBe(updatedPolicy.policyJson)
    const clearedWindows = await owner.updatePolicy({ channelId: "CHN-1", policy: { requestWindows: null } })
    expect(JSON.parse(clearedWindows.policyJson)).not.toHaveProperty("requestWindows")
    expect(JSON.parse(clearedWindows.policyJson)).toMatchObject({ maxRequestsPerWindow: 2, requestWindowMs: 60_000 })
    await expect(worker.updatePolicy({ channelId: "CHN-1", policy: { leaseMs: 5_000 } })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })

    const registered = await owner.registerWebhook({ channelId: "CHN-1", url: "https://receiver.example/hook", events: ["channel/message"] })
    expect(registered.webhook).toMatchObject({ id: "WHK-1", channelId: "CHN-1", enabled: true, purpose: "business", events: ["channel/message"] })
    expect(registered.signingSecret).toMatch(/^whsec_/)
    expect(registered.webhook).not.toHaveProperty("signingSecret")
    expect(await owner.listWebhooks("CHN-1")).toEqual([registered.webhook])
    const updatedHook = await owner.updateWebhook({ channelId: "CHN-1", webhookId: registered.webhook.id, url: "https://receiver.example/next", events: ["channel/message", "handoff/queued"] })
    expect(updatedHook).toMatchObject({ id: registered.webhook.id, url: "https://receiver.example/next", events: ["channel/message", "handoff/queued"], enabled: true })
    expect(await owner.setWebhookEnabled({ channelId: "CHN-1", webhookId: registered.webhook.id, enabled: false })).toMatchObject({ enabled: false })
    expect(await owner.setWebhookEnabled({ channelId: "CHN-1", webhookId: registered.webhook.id, enabled: true })).toMatchObject({ enabled: true })
    const rotated = await owner.rotateWebhookSecret({ channelId: "CHN-1", webhookId: registered.webhook.id })
    expect(rotated.signingSecret).toMatch(/^whsec_/)
    expect(rotated.signingSecret).not.toBe(registered.signingSecret)
    expect(await owner.listWebhookDeliveries("CHN-1")).toEqual([])
    expect(await owner.listWebhookAlerts("CHN-1", { limit: 10 })).toEqual([])
    await expect(owner.acknowledgeWebhookAlert({ channelId: "CHN-1", alertId: "WHA-404" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "webhook/not-found" } })
    await expect(owner.replayWebhookDelivery({ channelId: "CHN-1", deliveryId: "WHK-1:404" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "webhook/not-found" } })
    const detail = await owner.get("CHN-1")
    expect(detail.channel.id).toBe("CHN-1")
    expect(detail.participants.map(participant => [participant.memberId, participant.role])).toEqual([["USR-1", "owner"], ["USR-2", "worker"], ["USR-V", "observer"]])
    expect(detail.handoffs).toHaveLength(3)
    expect(detail.usage).toEqual([])
    expect(detail.approvals).toEqual([expect.objectContaining({ id: approval.id, status: "approved" })])
    expect(detail.webhooks).toEqual([rotated.webhook])
    expect(detail.webhookDeliveries).toEqual([])
    expect(detail.webhookAlerts).toEqual([])
    expect(JSON.stringify(detail)).not.toContain("whsec_")
    expect(await owner.removeWebhook({ channelId: "CHN-1", webhookId: registered.webhook.id })).toBe(true)
    expect(await owner.removeParticipant({ channelId: "CHN-1", memberId: "USR-V" })).toBe(true)
    expect((await owner.get("CHN-1")).participants.map(participant => participant.memberId)).toEqual(["USR-1", "USR-2"])

    expect(await owner.pause("CHN-1")).toMatchObject({ id: "CHN-1", pausedAt: expect.any(Number) })
    await expect(owner.request({ requestId: "paused-request", channelId: "CHN-1", assigneeId: "USR-2", bodyMd: "paused" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/paused" } })
    expect(await owner.resume("CHN-1")).toMatchObject({ id: "CHN-1" })
    expect((await owner.resume("CHN-1"))).not.toHaveProperty("pausedAt")
    expect(await owner.archive("CHN-1")).toMatchObject({ id: "CHN-1", archivedAt: expect.any(Number) })
    expect(await owner.dispatcherHealth("CHN-1")).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    expect(await owner.get("CHN-1")).toMatchObject({ dispatcherHealth: { state: "unclaimed", remainingMs: 0 } })
    await expect(worker.post({ requestId: "archived-post", channelId: "CHN-1", bodyMd: "no" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/archived" } })
    db.close()
  })

  it("fails closed for unknown, cross-workspace and missing principals and falls back only for in-process calls", async () => {
    const { ctx, db } = mounted({ ownerMemberId: "LOCAL-OWNER" })
    const unknown = ctx.extend({ invocation: invocationOf("USR-9", "owner", "WS-1", "service-account") }).get("matterChannels") as AgentChannelRemoteService
    const foreign = ctx.extend({ invocation: invocationOf("USR-9", "owner", "WS-OTHER") }).get("matterChannels") as AgentChannelRemoteService
    for (const remote of [unknown, foreign]) {
      await expect(remote.list()).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
      await expect(remote.create({ requestId: "should-not-create", name: "denied" })).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    }
    const local = ctx.get("matterChannels") as AgentChannelRemoteService
    const localChannel = await local.create({ requestId: "local-create", name: "In-process" })
    expect(localChannel.createdBy).toBe("LOCAL-OWNER")
    expect(await local.list()).toEqual([localChannel])
    await expect(foreign.list()).rejects.toMatchObject({ code: "channel/failure" })
    // A throwing resolver is treated as unauthenticated rather than escaping an arbitrary error through the gateway.
    const isolated = new Context()
    const direct = new AgentChannelRemoteService(isolated, new AgentChannelControllerService(db, { workspaceId: "WS-1" }), () => { throw new Error("identity backend unavailable") })
    await expect(direct.list()).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    db.close()
  })

  it("defense in depth: non-empty PAT scopes restrict channel actions even when the resolver admits the member", async () => {
    const { ctx, db } = mounted()
    const owner = as(ctx, "USR-1", "owner", ["channel.read", "channel.post", "channel.manage"])
    const readOnly = as(ctx, "USR-2", "member", ["channel.read"])
    const workerPat = as(ctx, "USR-2", "member", ["channel.work"])
    const channel = await owner.create({ requestId: "scoped-create", name: "Scoped Gateway" })
    await owner.addParticipant({ channelId: channel.id, memberId: "USR-2", role: "worker" })
    expect(await readOnly.list()).toEqual([channel])
    const posted = await owner.post({ requestId: "owner-post", channelId: channel.id, bodyMd: "owner message" })
    expect(await readOnly.readMessages(channel.id)).toMatchObject({ messages: [{ id: posted.id, bodyMd: "owner message" }] })
    for (const call of [
      () => readOnly.post({ requestId: "readonly-post", channelId: channel.id, bodyMd: "must not write" }),
      () => readOnly.request({ requestId: "readonly-request", channelId: channel.id, assigneeId: "USR-2", bodyMd: "must not delegate" }),
      () => readOnly.updatePolicy({ channelId: channel.id, policy: { leaseMs: 1_000 } }),
      () => readOnly.decideApproval({ channelId: channel.id, approvalId: "APR-1", decision: "approve" }),
      () => readOnly.registerWebhook({ channelId: channel.id, url: "https://receiver.example/hook" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    }
    const workerScoped = as(ctx, "USR-2", "member", ["channel.work"])
    await expect(workerScoped.list()).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    await expect(workerScoped.get(channel.id)).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    await expect(workerScoped.post({ requestId: "worker-pat-post", channelId: channel.id, bodyMd: "must not use user surface" }))
      .rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    // No denied action wrote anything: the channel still contains only the owner's message and no handoffs.
    const detail = await owner.get(channel.id)
    expect(detail.handoffs).toEqual([])
    expect(detail.approvals).toEqual([])
    expect(detail.webhooks).toEqual([])
    expect((await owner.readMessages(channel.id, { since: 0 })).messages.map(message => message.bodyMd)).toEqual(["owner message"])
    db.close()
  })

  it("projects dispatcherHealth only when the caller may channel.manage and keeps the explicit owner call gated", async () => {
    const { ctx, db } = mounted()
    const manageOwner = as(ctx, "USR-1", "owner", ["channel.read", "channel.manage"])
    const readOnlyOwner = as(ctx, "USR-1", "owner", ["channel.read"])
    const unrestrictedOwner = as(ctx, "USR-1", "owner", [])
    const channel = await manageOwner.create({ requestId: "health-scope", name: "Health Scope" })
    expect((await manageOwner.get(channel.id)).dispatcherHealth).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    expect((await unrestrictedOwner.get(channel.id)).dispatcherHealth).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    const readOnlyDetail = await readOnlyOwner.get(channel.id)
    expect(readOnlyDetail).not.toHaveProperty("dispatcherHealth")
    expect(readOnlyDetail.channel.id).toBe(channel.id)
    expect(readOnlyDetail.participants.map(participant => participant.memberId)).toEqual(["USR-1"])
    expect(readOnlyDetail.handoffs).toEqual([])
    await expect(readOnlyOwner.dispatcherHealth(channel.id)).rejects.toMatchObject({ code: "channel/failure", details: { domainCode: "channel/forbidden" } })
    expect(await manageOwner.dispatcherHealth(channel.id)).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    db.close()
  })

})
