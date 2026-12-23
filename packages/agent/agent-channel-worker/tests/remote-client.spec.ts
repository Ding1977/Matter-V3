import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { afterEach, expect, it } from "vitest"
import { createAgentChannelService } from "@matter/agent-channel"
import { createIdentityService } from "@matter/identity"
import { createMatterHttpServer } from "@matter/mcp"
import { openMatterDb } from "@matter/storage-sqlite"
import { ChannelWorker, RemoteWorkerChannelClient, RemoteWorkerRpcError, redeemWorkerRegistration, type ChannelWorkerRuntime } from "../src/index.ts"

const dirs: string[] = []
const servers: ReturnType<typeof createMatterHttpServer>[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it("runs a ChannelWorker over the real authenticated HTTP worker RPC round trip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-worker-remote-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret-pass-123" })
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const pat = identity.createPersonalToken({ requestId: "agent-pat", userId: agent.userId, name: "worker-host", scopes: ["channel.work"] })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const workerMember = { memberId: agent.userId, role: "member" as const }
  const channel = channels.createChannel(owner, { requestId: "ch", name: "cross-client" })
  channels.addParticipant(owner, channel.id, workerMember.memberId, "worker")
  channels.requestHandoff(owner, { requestId: "req", channelId: channel.id, assigneeId: workerMember.memberId, bodyMd: "execute through remote worker RPC" })

  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const client = new RemoteWorkerChannelClient({ baseUrl, token: pat.token })
  await client.registerWorker(workerMember, { runtime: "remote-test" })
  await client.heartbeatWorker(workerMember)
  expect(channels.listWorkers(owner, channel.id)).toEqual([expect.objectContaining({
    memberId: workerMember.memberId, name: "Agent", kind: "agent", runtime: "remote-test", registered: true, online: true,
  })])
  const runtime: ChannelWorkerRuntime = {
    async execute(task) {
      expect(task.requestMessage.bodyMd).toBe("execute through remote worker RPC")
      expect((await task.heartbeat()).status).toBe("leased")
      return { output: "remote round trip result", usage: { tokenUnits: 123, toolCalls: 2, source: "remote-test" } }
    },
  }
  const worker = new ChannelWorker({ member: workerMember, client, runtime, heartbeatMs: 60_000, pollMs: 5 })
  expect(await worker.runOnce(new AbortController().signal)).toBe(true)
  expect(channels.getHandoff(owner, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
  expect(channels.readMessages(owner, channel.id).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "remote round trip result" })
  expect(channels.listUsage(owner, channel.id)).toEqual([expect.objectContaining({ handoffId: "DSP-1", attemptCount: 1, tokenUnits: 123, toolCalls: 2, source: "remote-test" })])

  const invalid = new RemoteWorkerChannelClient({ baseUrl, token: "bad-token" })
  await expect(invalid.inbox(workerMember)).rejects.toMatchObject({ code: "unauthorized", status: 401 })
  await expect(invalid.inbox(workerMember)).rejects.toBeInstanceOf(RemoteWorkerRpcError)
  const missing = new RemoteWorkerChannelClient({ baseUrl: "http://127.0.0.1:1", token: pat.token, timeoutMs: 300 })
  await expect(missing.inbox(workerMember)).rejects.toMatchObject({ code: "WORKER_TRANSPORT_FAILED" })
})

it("round-trips runtime permission request/poll RPCs and only denies after the human owner resolves the approval", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-worker-approval-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret-pass-123" })
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const pat = identity.createPersonalToken({ requestId: "agent-pat", userId: agent.userId, name: "worker-host", scopes: ["channel.work"] })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const workerMember = { memberId: agent.userId, role: "member" as const }
  const channel = channels.createChannel(owner, { requestId: "ch-approval", name: "human approval" })
  channels.addParticipant(owner, channel.id, workerMember.memberId, "worker")
  channels.requestHandoff(owner, { requestId: "req-approval", channelId: channel.id, assigneeId: workerMember.memberId, bodyMd: "perform a gated runtime action" })
  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const client = new RemoteWorkerChannelClient({ baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, token: pat.token })
  const [handoff] = await client.inbox(workerMember)
  expect(handoff).toMatchObject({ id: "DSP-1", status: "queued", assigneeId: workerMember.memberId })
  const accepted = await client.accept(workerMember, { requestId: "accept-approval", handoffId: handoff!.id })
  expect(accepted).toMatchObject({ status: "leased", leaseVersion: 1 })
  const requested = await client.requestPermission({ requestId: "acp-77", handoffId: accepted.id, leaseVersion: accepted.leaseVersion, toolCallId: "call-1", toolKind: "file", toolTitle: "Write protected file" })
  expect(requested).toMatchObject({ id: "APR-1", handoffId: "DSP-1", leaseVersion: 1, toolCallId: "call-1", toolKind: "file", toolTitle: "Write protected file", status: "pending", clientRequestId: "acp-77" })
  expect((await client.permissionDecision({ handoffId: accepted.id, leaseVersion: 1, approvalId: requested.id })).status).toBe("pending")
  // The worker PAT cannot self-approve through owner MCP.
  const selfDecision = await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${pat.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action: "decideApproval", channelId: channel.id, approvalId: requested.id, decision: "approve" } } }) })
  expect([200, 403]).toContain(selfDecision.status)
  const selfPayload = await selfDecision.json() as { readonly result?: { readonly isError?: boolean; readonly content?: readonly { readonly text?: string }[] } }
  if (selfDecision.status === 200) expect(selfPayload.result?.isError).toBe(true)
  expect(JSON.stringify(selfPayload)).not.toMatch(/APPROVED|approved.*decidedAt/)
  expect(channels.permissionDecision(workerMember, accepted.id, 1, requested.id).status).toBe("pending")
  const denied = channels.decideApproval(owner, channel.id, requested.id, "deny")
  expect(denied).toMatchObject({ status: "denied", decidedBy: "USR-1" })
  expect(await client.permissionDecision({ handoffId: accepted.id, leaseVersion: 1, approvalId: requested.id })).toEqual(denied)
  expect(await client.inbox(workerMember)).toHaveLength(0)
  // Worker can still settle the handoff after the denied tool is refused by DSH; the denial is not a transport error.
  const completed = await client.complete(workerMember, { requestId: "complete-after-deny", handoffId: accepted.id, leaseVersion: 1, bodyMd: "permission denied; protected action was not executed" })
  expect(completed.handoff).toMatchObject({ status: "completed", attemptCount: 1 })
  expect(channels.listApprovals(owner, channel.id)).toEqual([denied])
  db.close()
})

it("keeps the RPC deadline active while reading a response body that never finishes", async () => {
  const hangingFetch = (async () => ({
    ok: true,
    status: 200,
    json: () => new Promise<never>(() => {}),
  }) as unknown as Response) as typeof globalThis.fetch
  const client = new RemoteWorkerChannelClient({ baseUrl: "http://127.0.0.1:1", token: "test-token", fetch: hangingFetch, timeoutMs: 40 })
  const started = Date.now()
  await expect(client.inbox({ memberId: "USR-B", role: "member" })).rejects.toMatchObject({ code: "WORKER_RPC_TIMEOUT" })
  expect(Date.now() - started).toBeLessThan(1_000)
})

it("aborts an in-flight RPC body read through the caller signal", async () => {
  const hangingFetch = (async () => ({
    ok: true,
    status: 200,
    json: () => new Promise<never>(() => {}),
  }) as unknown as Response) as typeof globalThis.fetch
  const client = new RemoteWorkerChannelClient({ baseUrl: "http://127.0.0.1:1", token: "test-token", fetch: hangingFetch, timeoutMs: 60_000 })
  const controller = new AbortController()
  const pending = client.permissionDecision({ handoffId: "DSP-1", leaseVersion: 1, approvalId: "APR-1" }, { signal: controller.signal })
  setTimeout(() => controller.abort(), 20)
  const started = Date.now()
  await expect(pending).rejects.toMatchObject({ code: "WORKER_RPC_ABORTED" })
  expect(Date.now() - started).toBeLessThan(1_000)
})

it("releases an accepted but unexecuted lease through the remote RPC client", async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-worker-remote-release-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret-pass-123" })
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const pat = identity.createPersonalToken({ requestId: "agent-pat", userId: agent.userId, name: "worker-host", scopes: ["channel.work"] })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const workerMember = { memberId: agent.userId, role: "member" as const }
  const channel = channels.createChannel(owner, { requestId: "ch-release", name: "remote release" })
  channels.addParticipant(owner, channel.id, workerMember.memberId, "worker")
  channels.requestHandoff(owner, { requestId: "req-release", channelId: channel.id, assigneeId: workerMember.memberId, bodyMd: "release before execution" })

  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const client = new RemoteWorkerChannelClient({ baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, token: pat.token })
  const accepted = await client.accept(workerMember, { requestId: "remote-accept", handoffId: "DSP-1" })
  expect(accepted).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
  const released = await client.release(workerMember, { requestId: "remote-release", handoffId: accepted.id, leaseVersion: accepted.leaseVersion })
  expect(released).toMatchObject({ status: "queued", attemptCount: 0, leaseVersion: 1 })
  expect(released.leaseExpiresAt).toBeUndefined()
  expect((await client.inbox(workerMember)).map(item => item.id)).toEqual(["DSP-1"])
  const reaccepted = await client.accept(workerMember, { requestId: "remote-accept-2", handoffId: accepted.id })
  expect(reaccepted).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 2 })
  db.close()
})

it("redeems a one-time registration code into a member token over the registration endpoint", async () => {
  const calls: { readonly url: string; readonly body: unknown }[] = []
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as unknown })
    return new Response(JSON.stringify({
      ok: true,
      result: {
        member: { workspaceId: "WS-1", userId: "USR-9", email: "bot@example.com", name: "Bot", role: "member", kind: "agent", status: "active" },
        token: { tokenId: "PAT-9", token: "registration-token" },
        channelId: "CHN-1", channelRole: "worker",
      },
    }), { status: 201, headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const redeemed = await redeemWorkerRegistration({
    baseUrl: "http://mini.local:3211/", code: "once-code", name: "Bot", email: "bot@example.com", workerId: "worker-bot", runtime: "codex", fetch: fakeFetch,
  })
  expect(redeemed).toMatchObject({ member: { userId: "USR-9", kind: "agent" }, token: { token: "registration-token" }, channelId: "CHN-1", channelRole: "worker" })
  expect(calls).toEqual([{
    url: "http://mini.local:3211/api/v1/agent-register",
    body: { code: "once-code", name: "Bot", email: "bot@example.com", workerId: "worker-bot", runtime: "codex" },
  }])
  const rejectedFetch = (async () => new Response(JSON.stringify({ ok: false, error: { code: "identity/conflict", message: "registration code was already used" } }), {
    status: 409, headers: { "content-type": "application/json" },
  })) as typeof globalThis.fetch
  await expect(redeemWorkerRegistration({ baseUrl: "http://mini.local:3211", code: "used", name: "Bot", fetch: rejectedFetch }))
    .rejects.toMatchObject({ code: "identity/conflict", status: 409 })
})
