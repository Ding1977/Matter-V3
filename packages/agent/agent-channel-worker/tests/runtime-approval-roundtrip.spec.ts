import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { afterEach, expect, it } from "vitest"
import { createAgentChannelService, type AgentChannelService, type ChannelMember } from "@matter/agent-channel"
import { createIdentityService } from "@matter/identity"
import { createMatterHttpServer } from "@matter/mcp"
import { openMatterDb } from "@matter/storage-sqlite"
import { createDaemonWorker, parseWorkerDaemonConfig } from "../src/index.ts"

const dirs: string[] = []
const servers: ReturnType<typeof createMatterHttpServer>[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const FAKE_DSH = (mode: string): string => `#!/usr/bin/env node
import readline from "node:readline"
const mode = "${mode}"
const rl = readline.createInterface({ input: process.stdin })
const send = value => process.stdout.write(JSON.stringify(value) + "\\n")
rl.on("line", line => {
  const m = JSON.parse(line)
  if (m.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } })
  if (m.id === 2) send({ jsonrpc: "2.0", id: 2, result: { sessionId: "session-runtime-approval" } })
  if (m.id === 3) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-runtime-approval", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "gated " } } } })
    send({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: "session-runtime-approval", toolCall: { toolCallId: "call-runtime-1", title: "Write protected runtime file", kind: "edit" }, options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }] } })
    if (mode === "exit") setTimeout(() => process.exit(7), 180)
  }
  if (m.id === 77 && m.result !== undefined) {
    const outcome = m.result.outcome.optionId || m.result.outcome.outcome
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-runtime-approval", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "result " + outcome } } } })
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-runtime-approval", update: { sessionUpdate: "tool_call", toolCallId: "call-runtime-1", title: "Write protected runtime file", kind: "edit", status: "completed" } } })
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-runtime-approval", update: { sessionUpdate: "usage_update", used: 13, size: 100 } } })
    send({ jsonrpc: "2.0", id: 3, result: { stopReason: outcome === "cancelled" ? "cancelled" : "end_turn" } })
  }
})
`

const FAKE_OPENCODE = (mode: string): string => `#!/usr/bin/env node
import readline from "node:readline"
const mode = "${mode}"
if (process.argv[2] !== "acp" || process.argv.length !== 3) process.exit(5)
const rl = readline.createInterface({ input: process.stdin })
const send = value => process.stdout.write(JSON.stringify(value) + "\\n")
rl.on("line", line => {
  const m = JSON.parse(line)
  if (m.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [], agentInfo: { name: "OpenCode", version: "fake-acp" } } })
  if (m.id === 2) send({ jsonrpc: "2.0", id: 2, result: { sessionId: "session-openCode-approval" } })
  if (m.id === 3) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "tool_call", toolCallId: "call-oc-1", title: "shell", kind: "execute", status: "pending" } } })
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "tool_call_update", toolCallId: "call-oc-1", title: "printf protected-marker", kind: "execute", status: "in_progress" } } })
    send({ jsonrpc: "2.0", id: 0, method: "session/request_permission", params: { sessionId: "session-openCode-approval", toolCall: { toolCallId: "call-oc-1", title: "printf protected-marker", kind: "execute", status: "pending" }, options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }] } })
    if (mode === "exit") setTimeout(() => process.exit(7), 180)
  }
  if (m.id === 0 && m.result !== undefined) {
    const selected = m.result.outcome.optionId || m.result.outcome.outcome
    if (selected === "once") {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "tool_call_update", toolCallId: "call-oc-1", title: "printf protected-marker", kind: "execute", status: "completed" } } })
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "usage_update", used: 17, size: 100 } } })
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "gated opencode allow-once" } } } })
      send({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })
    } else {
      if (selected === "reject") send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "tool_call_update", toolCallId: "call-oc-1", title: "printf protected-marker", kind: "execute", status: "failed" } } })
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-openCode-approval", update: { sessionUpdate: "usage_update", used: 9, size: 100 } } })
      send({ jsonrpc: "2.0", id: 3, result: { stopReason: "cancelled" } })
    }
  }
})
`

interface Harness {
  readonly db: ReturnType<typeof openMatterDb>
  readonly channels: AgentChannelService
  readonly owner: ChannelMember
  readonly worker: ChannelMember
  readonly channelId: string
  readonly baseUrl: string
  readonly ownerPat: string
  readonly workerPat: string
  readonly command: string
  readonly cwd: string
}

async function harness(prefix: string, mode = "wait", kind: "dsh" | "opencode" = "dsh"): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), `matter-daemon-${prefix}-`))
  dirs.push(dir)
  const command = join(dir, kind === "dsh" ? "fake-dsh.mjs" : "fake-opencode.mjs")
  writeFileSync(command, kind === "dsh" ? FAKE_DSH(mode) : FAKE_OPENCODE(mode))
  chmodSync(command, 0o755)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret-pass-123" })
  const ownerPat = identity.createPersonalToken({ requestId: "owner-pat", userId: "USR-1", name: "owner-client", scopes: ["channel.read", "channel.post", "channel.manage"] }).token
  const agent = identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const workerPat = identity.createPersonalToken({ requestId: "agent-pat", userId: agent.userId, name: "worker-host", scopes: ["channel.work"] }).token
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner: ChannelMember = { memberId: "USR-1", role: "owner" }
  const worker: ChannelMember = { memberId: agent.userId, role: "member" }
  const channel = channels.createChannel(owner, { requestId: "ch-runtime", name: "Runtime permission round trip" })
  channels.addParticipant(owner, channel.id, worker.memberId, "worker")
  channels.requestHandoff(owner, { requestId: "req-runtime", channelId: channel.id, assigneeId: worker.memberId, bodyMd: "run gated runtime tool" })
  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return { db, channels, owner, worker, channelId: channel.id, baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, ownerPat, workerPat, command, cwd: dir }
}

function daemon(h: Harness, overrides: { readonly permissionTimeoutMs?: number; readonly permissionPollMs?: number; readonly kind?: "dsh" | "opencode" } = {}) {
  const runtime = overrides.kind === "opencode"
    ? { kind: "opencode" as const, transport: "acp" as const, command: h.command, cwd: h.cwd, timeoutMs: 5_000, startupTimeoutMs: 5_000, permission: "ask" as const, permissionTimeoutMs: overrides.permissionTimeoutMs ?? 5_000, permissionPollMs: overrides.permissionPollMs ?? 10 }
    : { kind: "dsh" as const, command: h.command, cwd: h.cwd, profile: "acp", permission: "ask" as const, permissionTimeoutMs: overrides.permissionTimeoutMs ?? 5_000, permissionPollMs: overrides.permissionPollMs ?? 10 }
  const parsed = parseWorkerDaemonConfig({
    member: h.worker, baseUrl: h.baseUrl, token: { envVar: "MATTER_TEST_WORKER_PAT" }, runtime,
    workerId: overrides.kind === "opencode" ? "opencode-runtime-test" : "dsh-runtime-test", heartbeatMs: 60_000, pollMs: 5,
  })
  return createDaemonWorker(parsed, { MATTER_TEST_WORKER_PAT: h.workerPat })
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for daemon approval state")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function ownerRpc(h: Harness, args: Record<string, unknown>): Promise<{ readonly isError?: boolean; readonly content?: readonly { readonly text?: string }[] }> {
  return fetch(`${h.baseUrl}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.ownerPat}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: args } }) })
    .then(response => response.json() as Promise<{ readonly result?: { readonly isError?: boolean; readonly content?: readonly { readonly text?: string }[] } }>).then(payload => payload.result ?? {})
}

it("routes a real daemon DSH ask through HTTP to the owner's denial and commits the runtime's reject-once result without auto-approval", async () => {
  const h = await harness("deny")
  const running = daemon(h).runOnce(new AbortController().signal)
  const pending = await waitFor(() => h.channels.listApprovals(h.owner, h.channelId)[0])
  expect(pending).toMatchObject({ id: "APR-1", handoffId: "DSP-1", leaseVersion: 1, toolCallId: "call-runtime-1", toolKind: "edit", toolTitle: "Write protected runtime file", status: "pending", clientRequestId: "77" })
  // The owner reads the native panel's GET model and cannot see an approval before it is requested; runtime labels stay out of outbox summaries.
  const detail = await fetch(`${h.baseUrl}/api/v1/agent-channels/${h.channelId}`, { headers: { authorization: `Bearer ${h.ownerPat}` } }).then(response => response.json() as Promise<{ result: { approvals: unknown[] } }>)
  expect(detail.result.approvals).toEqual([pending])
  const outboxBefore = h.db.read(tx => tx.outbox.since(0, 100))
  expect(outboxBefore.filter(event => event.type === "handoff/approval-requested")).toHaveLength(1)
  expect(JSON.stringify(outboxBefore)).not.toContain("Write protected runtime file")
  const deniedResult = await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: pending.id, decision: "deny" })
  expect(deniedResult.isError).toBe(false)
  expect(JSON.parse(deniedResult.content?.[0]?.text ?? "{}")).toMatchObject({ id: "APR-1", status: "denied", decidedBy: "USR-1" })
  expect(await running).toBe(true)
  expect(h.channels.getHandoff(h.owner, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
  expect(h.channels.readMessages(h.owner, h.channelId).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "gated result reject-once" })
  expect(h.channels.listUsage(h.owner, h.channelId)).toEqual([expect.objectContaining({ handoffId: "DSP-1", tokenUnits: 13, toolCalls: 1, source: "dsh-acp:usage_update.used.max+unique.tool_call" })])
  expect(h.channels.listApprovals(h.owner, h.channelId)).toEqual([expect.objectContaining({ id: "APR-1", status: "denied", decidedBy: "USR-1" })])
  h.db.close()
})

it("maps one explicit owner approval to exactly one ACP allow-once selection while keeping the idempotent owner decision", async () => {
  const h = await harness("allow")
  const running = daemon(h).runOnce(new AbortController().signal)
  const pending = await waitFor(() => h.channels.listApprovals(h.owner, h.channelId)[0])
  expect(pending.status).toBe("pending")
  const approvedRaw = await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: pending.id, decision: "approve" })
  expect(approvedRaw.isError).toBe(false)
  const approved = JSON.parse(approvedRaw.content?.[0]?.text ?? "{}") as Record<string, unknown>
  expect(approved).toMatchObject({ id: "APR-1", status: "approved", decidedBy: "USR-1" })
  const repeated = await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: pending.id, decision: "approve" })
  expect(JSON.parse(repeated.content?.[0]?.text ?? "{}")).toEqual(approved)
  expect(await running).toBe(true)
  expect(h.channels.readMessages(h.owner, h.channelId).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "gated result allow-once" })
  expect(h.channels.listApprovals(h.owner, h.channelId)).toEqual([approved])
  expect(h.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-decided")).toHaveLength(1)
  expect((await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: pending.id, decision: "deny" })).isError).toBe(true)
  expect(h.channels.getHandoff(h.owner, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1 })
  h.db.close()
})

it("closes a pending Host approval fail-closed when the DSH child exits before any human decision", async () => {
  const h = await harness("exit", "exit")
  const running = daemon(h).runOnce(new AbortController().signal)
  expect(await running).toBe(true)
  const [approval] = h.channels.listApprovals(h.owner, h.channelId)
  expect(approval).toMatchObject({ id: "APR-1", status: "canceled" })
  expect(approval).not.toHaveProperty("decidedBy")
  const handoff = h.channels.getHandoff(h.owner, "DSP-1")
  expect(handoff).toMatchObject({ status: "failed", attemptCount: 1, errorCode: "DSH_ACP_FAILED" })
  expect(h.channels.readMessages(h.owner, h.channelId).messages.some(message => message.kind === "result")).toBe(false)
  const events = h.db.read(tx => tx.outbox.since(0, 100))
  expect(events.filter(event => event.type === "handoff/approval-decided")).toHaveLength(0)
  const closed = events.filter(event => event.type === "handoff/approval-closed").map(event => [(event.payload as Record<string, unknown>)["approvalId"], (event.payload as Record<string, unknown>)["reason"]])
  expect(closed).toHaveLength(1)
  expect(closed[0]?.[0]).toBe("APR-1")
  expect(["aborted", "lease_lost"]).toContain(closed[0]?.[1])
  expect((await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: "APR-1", decision: "approve" })).isError).toBe(true)
  h.db.close()
}, 15_000)

it("times out a locally bounded permission wait, withdraws the Host request as timed_out, and has DSH select reject-once", async () => {
  const h = await harness("timeout")
  const running = daemon(h, { permissionTimeoutMs: 120, permissionPollMs: 10 }).runOnce(new AbortController().signal)
  expect(await running).toBe(true)
  const approval = await waitFor(() => h.channels.listApprovals(h.owner, h.channelId)[0])
  expect(approval.status).toBe("canceled")
  expect(h.channels.readMessages(h.owner, h.channelId).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "gated result reject-once" })
  const closed = h.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-closed")
  expect(closed.map(event => [(event.payload as Record<string, unknown>)["approvalId"], (event.payload as Record<string, unknown>)["reason"]])).toEqual([["APR-1", "timed_out"]])
  h.db.close()
})

it("routes a real daemon OpenCode ACP ask through HTTP to one owner approval and executes with only allow-once", async () => {
  const h = await harness("oc-allow", "wait", "opencode")
  const running = daemon(h, { kind: "opencode" }).runOnce(new AbortController().signal)
  const pending = await waitFor(() => h.channels.listApprovals(h.owner, h.channelId)[0])
  expect(pending).toMatchObject({ id: "APR-1", handoffId: "DSP-1", leaseVersion: 1, clientRequestId: "0", toolCallId: "call-oc-1", toolKind: "execute", toolTitle: "printf protected-marker", status: "pending" })
  const approvedRaw = await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: "APR-1", decision: "approve" })
  expect(approvedRaw.isError).toBe(false)
  expect(await running).toBe(true)
  expect(h.channels.getHandoff(h.owner, "DSP-1")).toMatchObject({ status: "completed", attemptCount: 1, resultMessageId: "MSG-2" })
  expect(h.channels.readMessages(h.owner, h.channelId).messages.at(-1)).toMatchObject({ kind: "result", bodyMd: "gated opencode allow-once" })
  expect(h.channels.listUsage(h.owner, h.channelId)).toEqual([expect.objectContaining({ handoffId: "DSP-1", tokenUnits: 17, toolCalls: 1, source: "opencode-acp:usage_update.used.max+unique.tool_call" })])
  expect(h.channels.listApprovals(h.owner, h.channelId)).toEqual([expect.objectContaining({ id: "APR-1", status: "approved", decidedBy: "USR-1" })])
  h.db.close()
})

it("turns an owner denial of a real OpenCode ACP prompt into a non-retryable permission failure without a fabricated result", async () => {
  const h = await harness("oc-deny", "wait", "opencode")
  const running = daemon(h, { kind: "opencode" }).runOnce(new AbortController().signal)
  const pending = await waitFor(() => h.channels.listApprovals(h.owner, h.channelId)[0])
  expect(pending).toMatchObject({ status: "pending", toolTitle: "printf protected-marker", toolKind: "execute" })
  // OpenCode's ACP options include allow_always, but Matter only ever sends the explicit deny selection here.
  expect((await ownerRpc(h, { action: "decideApproval", channelId: h.channelId, approvalId: "APR-1", decision: "deny" })).isError).toBe(false)
  expect(await running).toBe(true)
  expect(h.channels.getHandoff(h.owner, "DSP-1")).toMatchObject({ status: "failed", attemptCount: 1, errorCode: "OPENCODE_PERMISSION_DENIED" })
  expect(h.channels.getHandoff(h.owner, "DSP-1").resultMessageId).toBeUndefined()
  expect(h.channels.readMessages(h.owner, h.channelId).messages.map(message => message.kind)).toEqual(["request"])
  expect(h.channels.listUsage(h.owner, h.channelId)).toEqual([expect.objectContaining({ handoffId: "DSP-1", attemptCount: 1, tokenUnits: 9, toolCalls: 1, source: "opencode-acp:usage_update.used.max+unique.tool_call" })])
  expect(h.channels.listApprovals(h.owner, h.channelId)).toEqual([expect.objectContaining({ id: "APR-1", status: "denied", decidedBy: "USR-1" })])
  h.db.close()
})

it("withdraws an OpenCode ACP approval as timed_out at the local deadline and reports a non-retryable expired-permission failure", async () => {
  const h = await harness("oc-timeout", "wait", "opencode")
  const running = daemon(h, { kind: "opencode", permissionTimeoutMs: 120, permissionPollMs: 10 }).runOnce(new AbortController().signal)
  expect(await running).toBe(true)
  expect(h.channels.getHandoff(h.owner, "DSP-1")).toMatchObject({ status: "failed", attemptCount: 1, errorCode: "OPENCODE_PERMISSION_EXPIRED" })
  expect(h.channels.readMessages(h.owner, h.channelId).messages.map(message => message.kind)).toEqual(["request"])
  expect(h.channels.listUsage(h.owner, h.channelId)).toEqual([expect.objectContaining({ handoffId: "DSP-1", tokenUnits: 9, toolCalls: 1, source: "opencode-acp:usage_update.used.max+unique.tool_call" })])
  expect(h.channels.listApprovals(h.owner, h.channelId)).toEqual([expect.objectContaining({ id: "APR-1", status: "canceled" })])
  const closed = h.db.read(tx => tx.outbox.since(0, 100)).filter(event => event.type === "handoff/approval-closed")
  expect(closed.map(event => [(event.payload as Record<string, unknown>)["approvalId"], (event.payload as Record<string, unknown>)["reason"]])).toEqual([["APR-1", "timed_out"]])
  h.db.close()
})
