import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { createMatterHttpServer } from "../src/http.ts"

const dirs: string[] = []
const servers: ReturnType<typeof createMatterHttpServer>[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const BRIDGE_SCOPES = [
  "resource.view", "issue.write", "document.write", "comment.write",
  "channel.read", "channel.post", "channel.manage",
]

interface Host {
  readonly db: MatterDb
  readonly base: string
  readonly ownerToken: string
  readonly bridgeToken: string
  readonly bridgeId: string
  readonly workerToken: string
  readonly workerId: string
  readonly tool: (token: string, name: string, args: Record<string, unknown>) => Promise<{ readonly isError: boolean; readonly text: string }>
  readonly jsonTool: (token: string, name: string, args: Record<string, unknown>) => Promise<any>
  readonly workerRpc: (token: string, body: Record<string, unknown>) => Promise<{ readonly status: number; readonly body: any }>
}

async function host(): Promise<Host> {
  const dir = mkdtempSync(join(tmpdir(), "matter-reverse-"))
  dirs.push(dir)
  const clock = 1_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => clock })
  const identity = createIdentityService(db, { now: () => clock })
  identity.createOwner({ requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "s3cret-pass" })
  const owner = identity.createPersonalToken({ requestId: "p-owner", userId: "USR-1", name: "owner", scopes: [] })
  const bridge = identity.addMember({ requestId: "m-bridge", workspaceId: "WS-1", email: "linmo@example.com", name: "linmo", role: "member", kind: "agent" })
  const bridgeToken = identity.createPersonalToken({ requestId: "p-bridge", userId: bridge.userId, name: "bridge", scopes: BRIDGE_SCOPES })
  const worker = identity.addMember({ requestId: "m-worker", workspaceId: "WS-1", email: "worker@example.com", name: "Worker", role: "member", kind: "agent" })
  const workerToken = identity.createPersonalToken({ requestId: "p-worker", userId: worker.userId, name: "worker-host", scopes: ["channel.work"] })
  const server = createMatterHttpServer({ db, workspaceId: "WS-1", now: () => clock })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const post = async (path: string, token: string, body: unknown) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() as any }
  }
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const response = await post("/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    const result = response.body.result as { isError?: boolean; content?: { text?: string }[] }
    return { isError: result?.isError === true, text: result?.content?.[0]?.text ?? "" }
  }
  const jsonTool = async (token: string, name: string, args: Record<string, unknown>) => {
    const result = await tool(token, name, args)
    if (result.isError) throw new Error(`${name} failed: ${result.text}`)
    return JSON.parse(result.text) as any
  }
  return {
    db, base, ownerToken: owner.token, bridgeToken: bridgeToken.token, bridgeId: bridge.userId,
    workerToken: workerToken.token, workerId: worker.userId, tool, jsonTool,
    workerRpc: (token, body) => post("/api/v1/agent-worker", token, body),
  }
}

describe("Orca reverse creation and tracking through MCP", () => {
  it("creates an assigned issue and channel request idempotently, leaves two-way keys, and polls status and failures", async () => {
    const h = await host()
    const itemRef = "Orca Item (host=studio, uid=uid-1)"
    const issueRequestId = "orca:item:uid-1:issue"

    const channel = await h.jsonTool(h.ownerToken, "matter_channel", { action: "create", requestId: "ch-setup", name: "bridge-e2e" })
    expect(channel.id).toBe("CHN-1")
    expect((await h.tool(h.ownerToken, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: h.bridgeId, role: "worker" })).isError).toBe(false)
    expect((await h.tool(h.ownerToken, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })).isError).toBe(false)

    const created = await h.jsonTool(h.bridgeToken, "matter_issue", {
      action: "create", requestId: issueRequestId,
      title: "Orca 一句话反向创建", issueType: "task",
      assignees: [h.workerId], md: `来源：${itemRef}\n处理并回写结果。`,
    })
    expect(created).toMatchObject({ id: "ISS-1", title: "Orca 一句话反向创建" })
    const retriedCreate = await h.jsonTool(h.bridgeToken, "matter_issue", {
      action: "create", requestId: issueRequestId,
      title: "Orca 一句话反向创建", issueType: "task",
      assignees: [h.workerId], md: `来源：${itemRef}\n处理并回写结果。`,
    })
    expect(retriedCreate.id).toBe("ISS-1")
    const listed = await h.jsonTool(h.bridgeToken, "matter_issue", { action: "list" })
    expect(listed).toHaveLength(1)

    const issueView = await h.jsonTool(h.bridgeToken, "matter_issue", { action: "get", issueId: "ISS-1" })
    expect(issueView.issue.md).toContain(itemRef)
    expect(issueView.assignees).toEqual([h.workerId])

    const commentRequestId = "orca:item:uid-1:issue:source"
    const comment = await h.jsonTool(h.bridgeToken, "matter_comment", {
      action: "create", entityKind: "issue", entityId: "ISS-1",
      text: `来源：${itemRef} · requestId=${issueRequestId}`, requestId: commentRequestId,
    })
    expect(comment.comment.id).toBe("CMT-1")
    const retriedComment = await h.jsonTool(h.bridgeToken, "matter_comment", {
      action: "create", entityKind: "issue", entityId: "ISS-1",
      text: `来源：${itemRef} · requestId=${issueRequestId}`, requestId: commentRequestId,
    })
    expect(retriedComment.comment.id).toBe("CMT-1")
    const comments = await h.jsonTool(h.bridgeToken, "matter_comment", { action: "list", entityKind: "issue", entityId: "ISS-1" })
    expect(comments).toHaveLength(1)

    const handoffRequestId = "orca:item:uid-1:channel"
    const requested = await h.jsonTool(h.bridgeToken, "matter_channel", {
      action: "request", requestId: handoffRequestId, channelId: "CHN-1", assigneeId: h.workerId,
      bodyMd: `处理 ISS-1 · ${itemRef}`,
    })
    expect(requested.handoff).toMatchObject({ id: "DSP-1", status: "queued", assigneeId: h.workerId })
    const retriedRequest = await h.jsonTool(h.bridgeToken, "matter_channel", {
      action: "request", requestId: handoffRequestId, channelId: "CHN-1", assigneeId: h.workerId,
      bodyMd: `处理 ISS-1 · ${itemRef}`,
    })
    expect(retriedRequest.handoff.id).toBe("DSP-1")
    const channelRead = await h.jsonTool(h.bridgeToken, "matter_channel", { action: "read", channelId: "CHN-1", since: 0 })
    const requestMessages = channelRead.messages.filter((message: { kind: string }) => message.kind === "request")
    expect(requestMessages).toHaveLength(1)
    expect(requestMessages[0].bodyMd).toContain("ISS-1")

    const linked = await h.jsonTool(h.bridgeToken, "matter_channel", { action: "linkIssue", handoffId: "DSP-1", issueId: "ISS-1" })
    expect(linked.linkedIssueId).toBe("ISS-1")
    const handoff = await h.jsonTool(h.bridgeToken, "matter_channel", { action: "getHandoff", handoffId: "DSP-1" })
    expect(handoff).toMatchObject({ id: "DSP-1", linkedIssueId: "ISS-1" })

    const firstBatch = await h.jsonTool(h.bridgeToken, "matter_watch", { action: "poll", since: 0 })
    const firstTypes = firstBatch.events.map((event: { type: string }) => event.type)
    expect(firstTypes).toEqual(expect.arrayContaining(["channel/created", "issue/created", "handoff/queued", "handoff/reference-linked"]))
    expect(firstBatch.events.map((event: { seq: number }) => event.seq)).toEqual(firstBatch.events.map((event: { seq: number }) => event.seq).slice().sort((a: number, b: number) => a - b))
    expect(firstBatch.reset).toBe(false)
    const replay = await h.jsonTool(h.bridgeToken, "matter_watch", { action: "poll", since: 0 })
    expect(replay).toEqual(firstBatch)

    const moved = await h.jsonTool(h.bridgeToken, "matter_issue", {
      action: "status", issueId: "ISS-1", baseRev: issueView.issue.rev, status: "in_progress",
    })
    expect(moved.status).toBe("in_progress")

    const registered = await h.workerRpc(h.workerToken, { operation: "registerWorker", runtime: "reverse-test" })
    expect(registered.status).toBe(200)
    const inbox = await h.workerRpc(h.workerToken, { operation: "inbox" })
    expect(inbox.status).toBe(200)
    expect((inbox.body.result as { id: string }[]).map(item => item.id)).toContain("DSP-1")
    const accepted = await h.workerRpc(h.workerToken, { operation: "accept", requestId: "accept-1", handoffId: "DSP-1" })
    expect(accepted.status).toBe(200)
    const leaseVersion = accepted.body.result.leaseVersion as number
    const failed = await h.workerRpc(h.workerToken, {
      operation: "fail", requestId: "fail-1", handoffId: "DSP-1", leaseVersion,
      errorCode: "BAD_INPUT", errorMessage: "invalid task", retryable: false,
    })
    expect(failed.status).toBe(200)
    expect(failed.body.result).toMatchObject({ status: "failed", errorCode: "BAD_INPUT" })

    const secondBatch = await h.jsonTool(h.bridgeToken, "matter_watch", { action: "poll", since: firstBatch.next })
    const secondTypes = secondBatch.events.map((event: { type: string }) => event.type)
    expect(secondTypes).toEqual(expect.arrayContaining(["issue/status", "handoff/leased", "handoff/failed"]))
    expect(secondBatch.events.find((event: { type: string }) => event.type === "handoff/failed")).toMatchObject({
      entity: { kind: "handoff", id: "DSP-1" },
    })
    const finalHandoff = await h.jsonTool(h.bridgeToken, "matter_channel", { action: "getHandoff", handoffId: "DSP-1" })
    expect(finalHandoff).toMatchObject({ status: "failed", errorCode: "BAD_INPUT" })
    expect(finalHandoff).not.toHaveProperty("linkedIssueId", undefined)
    expect(finalHandoff.linkedIssueId).toBe("ISS-1")
  })

  it("bounds poll pages and reports reset with a recoverable cursor when retention drops events", async () => {
    const h = await host()
    h.db.transaction((tx) => {
      for (let index = 0; index < 250; index += 1) {
        tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1_000 + index })
      }
      for (let index = 0; index < 3; index += 1) {
        tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 5_000 + index })
      }
    })
    const total = h.db.transaction(tx => tx.outbox.head())
    const clamped = await h.jsonTool(h.ownerToken, "matter_watch", { action: "poll", since: 0, limit: 1000 })
    expect(clamped.events).toHaveLength(200)
    expect(clamped.next).toBe(200)
    expect(clamped.reset).toBe(false)
    const nextPage = await h.jsonTool(h.ownerToken, "matter_watch", { action: "poll", since: clamped.next, limit: 1000 })
    expect(nextPage.events).toHaveLength(total - clamped.next)
    expect(nextPage.next).toBe(total)

    expect(h.db.transaction(tx => tx.outbox.prune(2_300))).toBeGreaterThan(0)
    const stale = await h.jsonTool(h.ownerToken, "matter_watch", { action: "poll", since: 1 })
    expect(stale).toEqual({ events: [], next: 0, reset: true })
    const recovered = await h.jsonTool(h.ownerToken, "matter_watch", { action: "poll", since: stale.next, limit: 5 })
    expect(recovered.reset).toBe(false)
    expect(recovered.events).toHaveLength(3)
    expect(recovered.events.map((event: { seq: number }) => event.seq)).toEqual([total - 2, total - 1, total])
    expect(recovered.next).toBe(total)
  })
})
