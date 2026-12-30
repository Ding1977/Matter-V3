import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { ISSUE_TOOL_ACTIONS, issueToolMcpSchema } from "@matter/tool-issue"
import { createMcpHandler, tools, type JsonRpcRequest, type JsonRpcResponse } from "../src/index.ts"

const dirs: string[] = []

interface Host {
  readonly db: MatterDb
  readonly tokens: {
    readonly owner: string
    readonly viewer: string
    readonly worker: string
    readonly readOnly: string
    readonly scopedRead: string
    readonly scopedWrite: string
    readonly ownerTokenId: string
  }
  readonly call: (request: JsonRpcRequest) => JsonRpcResponse
  readonly setToken: (token: string | undefined) => void
  readonly revoke: (tokenId: string) => void
}

/**
 * Host a handler with a seeded owner and a viewer token.
 * @returns the database, tokens and call helpers.
 */
function createHost(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-mcp-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const clock = 1_000
  const identity = createIdentityService(db, { now: () => clock })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    password: "s3cret-pass",
  })
  const owner = identity.createPersonalToken({ requestId: "p1", userId: "USR-1", name: "owner", scopes: [] })
  const viewer = identity.addMember({
    requestId: "m1", workspaceId: "WS-1", email: "v@example.com", name: "Viewer", role: "viewer",
  })
  const viewerToken = identity.createPersonalToken({
    requestId: "p2", userId: viewer.userId, name: "viewer", scopes: [],
  })
  const worker = identity.addMember({
    requestId: "m2", workspaceId: "WS-1", email: "w@example.com", name: "Worker", role: "member",
  })
  const workerToken = identity.createPersonalToken({
    requestId: "p3", userId: worker.userId, name: "worker", scopes: [],
  })
  const readOnlyToken = identity.createPersonalToken({
    requestId: "p4", userId: worker.userId, name: "readonly", scopes: ["channel.read"],
  })
  const scopedRead = identity.createPersonalToken({
    requestId: "p5", userId: "USR-1", name: "read-only", scopes: ["resource.view"],
  })
  const scopedWrite = identity.createPersonalToken({
    requestId: "p6", userId: "USR-1", name: "write-only", scopes: ["issue.write"],
  })

  let current: string | undefined = owner.token
  const handler = createMcpHandler({
    db,
    workspaceId: "WS-1",
    resolveToken: () => current,
    now: () => clock,
    // This fixture registers a loopback webhook receiver; non-public targets need an explicit allowlist.
    webhookAllowedHosts: ["127.0.0.1"],
  })
  return {
    db,
    tokens: {
      owner: owner.token, viewer: viewerToken.token, worker: workerToken.token, readOnly: readOnlyToken.token,
      scopedRead: scopedRead.token, scopedWrite: scopedWrite.token, ownerTokenId: owner.tokenId,
    },
    call: (request) => handler(request),
    setToken: (token) => { current = token },
    revoke: (tokenId) => {
      db.transaction((tx) => { tx.sessions.revokeToken(tokenId, 2_000) })
    },
  }
}

/**
 * Call one tool.
 * @param host - test host.
 * @param name - tool name.
 * @param args - tool arguments.
 * @returns the response.
 */
function callTool(host: Host, name: string, args: Record<string, unknown>): JsonRpcResponse {
  return host.call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
}

/**
 * Read the text payload of one tool response.
 * @param response - JSON-RPC response.
 * @returns `isError` plus the joined text.
 */
function payloadOf(response: JsonRpcResponse): { readonly isError: boolean; readonly text: string } {
  const result = response.result as { isError?: boolean; content?: { text?: string }[] } | undefined
  return { isError: result?.isError === true, text: result?.content?.[0]?.text ?? "" }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("mcp protocol", () => {
  it("answers initialize", () => {
    const host = createHost()
    const response = host.call({ jsonrpc: "2.0", id: 1, method: "initialize" })
    expect(response.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "matter-mcp" },
    })
    host.db.close()
  })

  it("lists seven tools whose permission table covers every action", () => {
    expect(tools().map((tool) => tool.name)).toEqual([
      "matter_issue", "matter_project", "matter_doc", "matter_comment", "matter_timeline", "matter_channel", "matter_watch",
    ])
    const issue = tools()[0]
    expect(issue?.actions).toEqual([...ISSUE_TOOL_ACTIONS])
    expect(issue?.inputSchema).toEqual(issueToolMcpSchema())
    for (const tool of tools()) {
      expect(Object.keys(tool.permission).sort()).toEqual([...tool.actions].sort())
    }
    const host = createHost()
    const response = host.call({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    expect((response.result as { tools: { name: string }[] }).tools).toHaveLength(7)
    host.db.close()
  })

  it("rejects an unknown method", () => {
    const host = createHost()
    const response = host.call({ jsonrpc: "2.0", id: 1, method: "nope/list" })
    expect(response.error?.code).toBe(-32601)
    host.db.close()
  })

  it("lists the resource templates", () => {
    const host = createHost()
    const response = host.call({ jsonrpc: "2.0", id: 1, method: "resources/list" })
    const resources = (response.result as { resources: { uri: string }[] }).resources
    expect(resources.map((item) => item.uri)).toEqual([
      "matter://issue/{id}", "matter://doc/{id}", "matter://timeline/{kind}/{id}",
    ])
    host.db.close()
  })
})

describe("mcp authorization", () => {
  it("refuses every call without a token", () => {
    const host = createHost()
    host.setToken(undefined)
    const response = callTool(host, "matter_issue", { action: "list" })
    expect(response.error?.message).toMatch(/unauthorized/)
    host.db.close()
  })

  it("refuses an unknown token", () => {
    const host = createHost()
    host.setToken("not-a-token")
    const response = callTool(host, "matter_issue", { action: "list" })
    expect(response.error?.message).toMatch(/unauthorized/)
    host.db.close()
  })

  it("stops accepting a revoked token on the next call", () => {
    const host = createHost()
    expect(callTool(host, "matter_issue", { action: "list" }).error).toBeUndefined()
    host.revoke(host.tokens.ownerTokenId)
    expect(callTool(host, "matter_issue", { action: "list" }).error?.message).toMatch(/unauthorized/)
    host.db.close()
  })

  it("narrows tool calls and resource reads by token scope", () => {
    const host = createHost()
    host.setToken(host.tokens.scopedRead)
    expect(payloadOf(callTool(host, "matter_issue", { action: "list" })).isError).toBe(false)
    const denied = payloadOf(callTool(host, "matter_issue", {
      action: "create", requestId: "s1", title: "Scoped no", issueType: "task",
    }))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/token scope does not grant issue.write/)

    host.setToken(host.tokens.scopedWrite)
    const read = payloadOf(callTool(host, "matter_issue", { action: "list" }))
    expect(read.isError).toBe(true)
    expect(read.text).toMatch(/token scope does not grant resource.view/)
    const resourceRead = host.call({
      jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "matter://issue/ISS-1" },
    })
    const resourcePayload = resourceRead.result as { isError?: boolean; content?: { text?: string }[] }
    expect(resourcePayload.isError).toBe(true)
    expect(resourcePayload.content?.[0]?.text).toMatch(/token scope does not grant resource.view/)
    host.db.close()
  })

  it("lets a viewer read but refuses a write before touching the database", () => {
    const host = createHost()
    host.setToken(host.tokens.viewer)
    expect(payloadOf(callTool(host, "matter_issue", { action: "list" })).isError).toBe(false)

    const denied = payloadOf(callTool(host, "matter_issue", {
      action: "create", requestId: "r1", title: "越权", issueType: "task",
    }))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/forbidden: role viewer/)
    // The refusal happened before any write: nothing was created.
    const after = payloadOf(callTool(host, "matter_issue", { action: "list" }))
    expect(JSON.parse(after.text)).toEqual([])
    host.db.close()
  })

  it("lets a scoped writer append bot timeline entries but refuses a read-only token", () => {
    const host = createHost()
    callTool(host, "matter_issue", {
      action: "create", requestId: "timeline-issue", title: "Timeline", issueType: "task",
    })
    const append = {
      action: "append", issueId: "ISS-1", requestId: "step-request", sourceKind: "dsh-todo",
      sourceId: "orca:bot:1", event: "bots/step",
      payload: {
        sourceKind: "dsh-todo", sourceId: "orca:bot:1", content: "Read the work item",
        status: "active", sessionId: "orca:bot", seq: 1, index: 0, at: 1_000,
      },
    }

    host.setToken(host.tokens.readOnly)
    const denied = payloadOf(callTool(host, "matter_timeline", append))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/token scope does not grant issue.write/)

    host.setToken(host.tokens.scopedWrite)
    const written = payloadOf(callTool(host, "matter_timeline", append))
    expect(written.isError).toBe(false)
    expect(JSON.parse(written.text)).toMatchObject({
      issueId: "ISS-1", event: "bots/step", actorId: "USR-1", duplicate: false,
    })

    const replay = payloadOf(callTool(host, "matter_timeline", append))
    expect(replay.isError).toBe(false)
    expect(JSON.parse(replay.text)).toMatchObject({ duplicate: true, issueId: "ISS-1" })

    host.setToken(host.tokens.scopedRead)
    expect(payloadOf(callTool(host, "matter_timeline", {
      action: "list", subjectKind: "issue", subjectId: "ISS-1",
    })).isError).toBe(false)
    expect(host.db.read(tx => tx.activity.list("issue", "ISS-1"))).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "bots/step", actorId: "USR-1", entityId: "ISS-1" }),
    ]))
    host.db.close()
  })
})

describe("mcp tools", () => {
  it("creates, reads and lists a work item as the owner", () => {
    const host = createHost()
    const created = payloadOf(callTool(host, "matter_issue", {
      action: "create",
      requestId: "r1",
      title: "MCP 建的单",
      issueType: "feature",
      priority: "p2",
      areas: ["pm"],
      labels: ["docs"],
      md: "## 背景\n\n真实需求正文",
    }))
    expect(created.isError).toBe(false)
    const issue = JSON.parse(created.text) as { id: string; issueType: string; priority: string; areas: string[] }
    expect(issue).toMatchObject({ id: "ISS-1", issueType: "feature", priority: "p2", areas: ["pm"] })

    const got = payloadOf(callTool(host, "matter_issue", { action: "get", issueId: "ISS-1" }))
    expect(got.isError).toBe(false)
    expect(JSON.parse(got.text)).toMatchObject({ issue: { id: "ISS-1", md: "## 背景\n\n真实需求正文" } })

    const updated = payloadOf(callTool(host, "matter_issue", {
      action: "update", issueId: "ISS-1", baseRev: 1, priority: "p1", projectId: "PRJ-1",
    }))
    expect(updated.isError).toBe(false)
    expect(JSON.parse(updated.text)).toMatchObject({ id: "ISS-1", priority: "p1", projectId: "PRJ-1" })

    const content = payloadOf(callTool(host, "matter_issue", {
      action: "updateContent", issueId: "ISS-1", baseContentRev: 1, md: "## 验收\n\n已补充",
    }))
    expect(content.isError).toBe(false)
    expect(JSON.parse(content.text)).toMatchObject({ id: "ISS-1", md: "## 验收\n\n已补充" })

    const filtered = payloadOf(callTool(host, "matter_issue", { action: "list", query: "真实需求" }))
    expect(filtered.isError).toBe(false)
    expect(JSON.parse(filtered.text)).toHaveLength(0)
    const byTitle = payloadOf(callTool(host, "matter_issue", { action: "list", query: "MCP" }))
    expect(byTitle.isError).toBe(false)
    expect(JSON.parse(byTitle.text)).toHaveLength(1)
    expect(payloadOf(callTool(host, "matter_issue", { action: "list" })).isError).toBe(false)
    host.db.close()
  })

  it("accepts schema-nullable fields as absent when creating a work item", () => {
    const host = createHost()
    const created = payloadOf(callTool(host, "matter_issue", {
      action: "create",
      requestId: "null-r1",
      title: "空字段创建",
      issueType: "task",
      priority: null,
      kind: null,
      projectId: null,
      parentId: null,
      milestone: null,
      startDate: null,
      dueDate: null,
    }))
    expect(created.isError).toBe(false)
    const issue = JSON.parse(created.text) as Record<string, unknown>
    expect(issue).toMatchObject({ id: "ISS-1", status: "todo" })
    for (const key of ["priority", "kind", "projectId", "parentId", "milestone", "startDate", "dueDate"]) {
      expect(issue).not.toHaveProperty(key)
    }
    host.db.close()
  })

  it("filters work items by assignee and fetches an id batch without extra calls", () => {
    const host = createHost()
    callTool(host, "matter_issue", {
      action: "create", requestId: "batch-1", title: "First", issueType: "task", assignees: ["USR-1"],
    })
    callTool(host, "matter_issue", {
      action: "create", requestId: "batch-2", title: "Second", issueType: "task",
    })
    callTool(host, "matter_issue", {
      action: "create", requestId: "batch-3", title: "Third", issueType: "task", assignees: ["USR-1"],
    })

    const byAssignee = payloadOf(callTool(host, "matter_issue", {
      action: "list", status: "todo", assigneeId: "USR-1",
    }))
    expect(byAssignee.isError).toBe(false)
    expect(JSON.parse(byAssignee.text).map((issue: { readonly id: string }) => issue.id)).toEqual(["ISS-1", "ISS-3"])

    const batch = payloadOf(callTool(host, "matter_issue", {
      action: "list", ids: ["ISS-1", "ISS-3"], assigneeId: "USR-1",
    }))
    expect(batch.isError).toBe(false)
    expect(JSON.parse(batch.text).map((issue: { readonly id: string }) => issue.id)).toEqual(["ISS-1", "ISS-3"])
    host.db.close()
  })

  it("creates a close-gate refusal as a routed tool error", () => {
    const host = createHost()
    callTool(host, "matter_issue", { action: "create", requestId: "r1", title: "关门禁", issueType: "task" })
    const refused = payloadOf(callTool(host, "matter_issue", {
      action: "status", issueId: "ISS-1", baseRev: 1, status: "done",
    }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/deliverable/)
    host.db.close()
  })

  it("rejects an unknown action", () => {
    const host = createHost()
    const result = payloadOf(callTool(host, "matter_issue", { action: "archiveAll" }))
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/unknown action/)
    host.db.close()
  })

  it("reads a work item through a resource uri", () => {
    const host = createHost()
    callTool(host, "matter_issue", { action: "create", requestId: "r1", title: "资源", issueType: "task" })
    const response = host.call({
      jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "matter://issue/ISS-1" },
    })
    const contents = (response.result as { contents: { text: string }[] }).contents
    expect(JSON.parse(contents[0]?.text ?? "{}")).toMatchObject({ issue: { id: "ISS-1" } })
    host.db.close()
  })

  it("polls the event stream with a cursor through matter_watch", () => {
    const host = createHost()
    host.db.transaction((tx) => {
      tx.outbox.append({
        type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 10,
      })
      tx.outbox.append({
        type: "issue/changed", entityKind: "issue", entityId: "ISS-2", actorId: "USR-1", at: 20,
      })
    })

    const first = payloadOf(callTool(host, "matter_watch", { action: "poll", since: 0, limit: 1 }))
    expect(first.isError).toBe(false)
    expect(JSON.parse(first.text)).toMatchObject({
      next: 1,
      reset: false,
      events: [{ seq: 1, type: "issue/changed", entity: { kind: "issue", id: "ISS-1" } }],
    })

    const second = payloadOf(callTool(host, "matter_watch", { action: "poll", since: 1 }))
    const batch = JSON.parse(second.text) as { next: number; events: { seq: number; entity: { id: string } }[] }
    expect(batch.next).toBe(2)
    expect(batch.events.map((event) => event.entity.id)).toEqual(["ISS-2"])

    const empty = payloadOf(callTool(host, "matter_watch", { action: "poll", since: 2 }))
    expect(JSON.parse(empty.text)).toEqual({ events: [], next: 2, reset: false })

    // A viewer holds resource.view, so polling is allowed; an unknown action is not.
    host.setToken(host.tokens.viewer)
    expect(payloadOf(callTool(host, "matter_watch", { action: "poll", since: 0 })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_watch", { action: "follow" })).text).toMatch(/unknown action/)
    host.db.close()
  })

  it("refuses an unsupported resource uri", () => {
    const host = createHost()
    const response = host.call({
      jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "matter://secret/1" },
    })
    expect(response.error?.code).toBe(-32602)
    host.db.close()
  })
})

describe("mcp stdio transport", () => {
  it("answers two messages from one chunk and survives a bad line", async () => {
    const { serveStdio } = await import("../src/index.ts")
    const host = createHost()
    const { PassThrough } = await import("node:stream")
    const input = new PassThrough()
    const output = new PassThrough()
    const received: string[] = []
    output.setEncoding("utf8")
    output.on("data", (chunk: string) => { received.push(chunk) })

    serveStdio({
      db: host.db,
      workspaceId: "WS-1",
      resolveToken: () => host.tokens.owner,
    }, { input, output })

    input.write(`${[
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      "not json",
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ].join("\n")}\n`)

    const lines = received.join("").trim().split("\n").map((line) => JSON.parse(line) as { id: number | null; error?: { code: number } })
    expect(lines).toHaveLength(3)
    expect(lines[0]?.id).toBe(1)
    expect(lines[1]?.error?.code).toBe(-32700)
    expect(lines[2]?.id).toBe(2)
    host.db.close()
  })
})


describe("mcp agent channel", () => {
  it("exposes model-safe channel actions while keeping lease controls off the model tool", () => {
    const host = createHost()
    const created = payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "ch", name: "pair" }))
    expect(created.isError).toBe(false)
    expect(JSON.parse(created.text)).toMatchObject({ id: "CHN-1", createdBy: "USR-1" })
    const added = payloadOf(callTool(host, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: "USR-3", role: "worker" }))
    expect(added.isError).toBe(false)
    host.setToken(host.tokens.readOnly)
    expect(payloadOf(callTool(host, "matter_channel", { action: "list" })).isError).toBe(false)
    const scopeDenied = payloadOf(callTool(host, "matter_channel", { action: "post", requestId: "denied-scope", channelId: "CHN-1", bodyMd: "nope" }))
    expect(scopeDenied.isError).toBe(true)
    expect(scopeDenied.text).toMatch(/token scope does not grant channel.post/)
    host.setToken(host.tokens.owner)
    const posted = payloadOf(callTool(host, "matter_channel", { action: "post", requestId: "m1", channelId: "CHN-1", bodyMd: "hello from owner" }))
    expect(JSON.parse(posted.text)).toMatchObject({ id: "MSG-1", seq: 1, senderId: "USR-1" })

    host.setToken(host.tokens.worker)
    const requested = payloadOf(callTool(host, "matter_channel", { action: "request", requestId: "r1", channelId: "CHN-1", assigneeId: "USR-1", bodyMd: "please check" }))
    expect(requested.isError).toBe(false)
    expect(JSON.parse(requested.text)).toMatchObject({ handoff: { id: "DSP-1", status: "queued", assigneeId: "USR-1" } })

    host.setToken(host.tokens.owner)
    const denied = payloadOf(callTool(host, "matter_channel", { action: "accept", requestId: "a1", handoffId: "DSP-1" }))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/unknown action/)
    const read = JSON.parse(payloadOf(callTool(host, "matter_channel", { action: "read", channelId: "CHN-1", since: 0 })).text)
    expect(read.messages.map((m: { kind: string }) => m.kind)).toEqual(["message", "request"])
    const canceled = payloadOf(callTool(host, "matter_channel", { action: "cancel", requestId: "cancel-request", handoffId: "DSP-1" }))
    expect(JSON.parse(canceled.text)).toMatchObject({ status: "canceled", requesterId: "USR-3", assigneeId: "USR-1" })
    host.db.close()
  })

  it("exposes owner pause/resume governance and keeps lease controls off the model tool", () => {
    const host = createHost()
    expect(payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "gov", name: "governed", policy: { maxRequestsPerWindow: 1, requestWindowMs: 60_000 } })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: "USR-3", role: "worker" })).isError).toBe(false)
    const queued = payloadOf(callTool(host, "matter_channel", { action: "request", requestId: "queued-before-pause", channelId: "CHN-1", assigneeId: "USR-3", bodyMd: "already queued" }))
    expect(queued.isError).toBe(false)
    const paused = payloadOf(callTool(host, "matter_channel", { action: "pause", channelId: "CHN-1" }))
    expect(paused.isError).toBe(false)
    expect(JSON.parse(paused.text).pausedAt).toBeTypeOf("number")
    host.setToken(host.tokens.worker)
    const nonOwnerPause = payloadOf(callTool(host, "matter_channel", { action: "resume", channelId: "CHN-1" }))
    expect(nonOwnerPause.isError).toBe(true)
    expect(nonOwnerPause.text).toMatch(/only a channel owner/)
    host.setToken(host.tokens.owner)
    const blocked = payloadOf(callTool(host, "matter_channel", { action: "request", requestId: "blocked-new", channelId: "CHN-1", assigneeId: "USR-3", bodyMd: "must wait" }))
    expect(blocked.isError).toBe(true)
    expect(blocked.text).toMatch(/paused by an owner/)
    const resumed = payloadOf(callTool(host, "matter_channel", { action: "resume", channelId: "CHN-1" }))
    expect(resumed.isError).toBe(false)
    expect(JSON.parse(resumed.text)).not.toHaveProperty("pausedAt")
    // The pre-existing queued request still counts against the one-per-window budget.
    const throttled = payloadOf(callTool(host, "matter_channel", { action: "request", requestId: "second-too-soon", channelId: "CHN-1", assigneeId: "USR-3", bodyMd: "too many" }))
    expect(throttled.isError).toBe(true)
    expect(throttled.text).toMatch(/allows 1 new handoffs per 60000ms/)
    host.db.close()
  })

  it("registers, rotates and toggles owner-only webhooks once, keeps secrets out of reads, and rejects worker administration", () => {
    const host = createHost()
    expect(payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "hook-ch", name: "hooked" })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: "USR-3", role: "worker" })).isError).toBe(false)
    const registered = payloadOf(callTool(host, "matter_channel", { action: "registerWebhook", channelId: "CHN-1", url: "http://127.0.0.1:7555/hook", events: ["channel/message"] }))
    expect(registered.isError).toBe(false)
    const parsed = JSON.parse(registered.text) as { webhook: { id: string; url: string; events: string[]; secret?: string; updatedAt: number }; signingSecret: string }
    expect(parsed.webhook).toMatchObject({ id: "WHK-1", events: ["channel/message"] })
    expect(parsed.webhook).not.toHaveProperty("secret")
    expect(parsed.signingSecret).toMatch(/^whsec_/)
    const listed = payloadOf(callTool(host, "matter_channel", { action: "listWebhooks", channelId: "CHN-1" }))
    expect(listed.isError).toBe(false)
    expect(JSON.parse(listed.text)).toHaveLength(1)
    expect(listed.text).not.toContain(parsed.signingSecret)
    expect(listed.text).not.toContain('"secret"')
    const rotated = payloadOf(callTool(host, "matter_channel", { action: "rotateWebhookSecret", channelId: "CHN-1", webhookId: "WHK-1" }))
    expect(rotated.isError).toBe(false)
    const rotatedValue = JSON.parse(rotated.text) as { webhook: { id: string; url: string; events: string[]; secret?: string; signingSecret?: string; updatedAt: number }; signingSecret: string }
    expect(rotatedValue.webhook).toMatchObject({ id: "WHK-1", url: "http://127.0.0.1:7555/hook", events: ["channel/message"] })
    expect(rotatedValue.webhook).not.toHaveProperty("secret")
    expect(rotatedValue.webhook).not.toHaveProperty("signingSecret")
    expect(rotatedValue.signingSecret).toMatch(/^whsec_/)
    expect(rotatedValue.signingSecret).not.toBe(parsed.signingSecret)
    expect(rotatedValue.webhook.updatedAt).toBeGreaterThanOrEqual(parsed.webhook.updatedAt)
    const listedAfterRotation = payloadOf(callTool(host, "matter_channel", { action: "listWebhooks", channelId: "CHN-1" }))
    expect(listedAfterRotation.isError).toBe(false)
    expect(listedAfterRotation.text).not.toContain(rotatedValue.signingSecret)
    expect(listedAfterRotation.text).not.toContain(parsed.signingSecret)
    expect(listedAfterRotation.text).not.toContain('"signingSecret"')
    const disabled = payloadOf(callTool(host, "matter_channel", { action: "setWebhookEnabled", channelId: "CHN-1", webhookId: "WHK-1", enabled: false }))
    expect(disabled.isError).toBe(false)
    expect(JSON.parse(disabled.text)).toMatchObject({ id: "WHK-1", enabled: false })
    expect(JSON.parse(payloadOf(callTool(host, "matter_channel", { action: "listWebhooks", channelId: "CHN-1" })).text)).toEqual([expect.objectContaining({ id: "WHK-1", enabled: false })])
    expect(JSON.parse(disabled.text)).not.toHaveProperty("signingSecret")
    const enabled = payloadOf(callTool(host, "matter_channel", { action: "setWebhookEnabled", channelId: "CHN-1", webhookId: "WHK-1", enabled: true }))
    expect(enabled.isError).toBe(false)
    expect(JSON.parse(enabled.text)).toMatchObject({ id: "WHK-1", enabled: true })
    expect(payloadOf(callTool(host, "matter_channel", { action: "setWebhookEnabled", channelId: "CHN-1", webhookId: "WHK-1", enabled: "yes" })).isError).toBe(true)
    host.setToken(host.tokens.worker)
    const denied = payloadOf(callTool(host, "matter_channel", { action: "registerWebhook", channelId: "CHN-1", url: "https://receiver.example/hook" }))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/only a channel owner/)
    const deniedRotate = payloadOf(callTool(host, "matter_channel", { action: "rotateWebhookSecret", channelId: "CHN-1", webhookId: "WHK-1" }))
    expect(deniedRotate.isError).toBe(true)
    expect(deniedRotate.text).toMatch(/only a channel owner/)
    const deniedToggle = payloadOf(callTool(host, "matter_channel", { action: "setWebhookEnabled", channelId: "CHN-1", webhookId: "WHK-1", enabled: true }))
    expect(deniedToggle.isError).toBe(true)
    expect(deniedToggle.text).toMatch(/only a channel owner/)
    host.setToken(host.tokens.owner)
    const missingToggle = payloadOf(callTool(host, "matter_channel", { action: "setWebhookEnabled", channelId: "CHN-1", webhookId: "WHK-missing", enabled: true }))
    expect(missingToggle.isError).toBe(true)
    expect(missingToggle.text).toMatch(/no webhook subscription/)
    const missingRotate = payloadOf(callTool(host, "matter_channel", { action: "rotateWebhookSecret", channelId: "CHN-1", webhookId: "WHK-missing" }))
    expect(missingRotate.isError).toBe(true)
    expect(missingRotate.text).toMatch(/no webhook subscription/)
    expect(payloadOf(callTool(host, "matter_channel", { action: "listWebhookDeliveries", channelId: "CHN-1" })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" })).text).toBe("[]")
    host.db.transaction(tx => {
      tx.channelWebhooks.insertAlert({ id: "WHA-1", workspaceId: "WS-1", channelId: "CHN-1", subscriptionId: "WHK-1", kind: "auto_disabled", createdAt: 1_234, payloadJson: JSON.stringify({ webhookId: "WHK-1", deliveryId: "WHK-1:1", consecutiveFailures: 1, threshold: 1, reason: "dead_delivery", nextProbeAt: 2_345 }) })
      tx.channelWebhooks.insertAlert({ id: "WHA-2", workspaceId: "WS-1", channelId: "CHN-1", subscriptionId: "WHK-1", kind: "probe_failed", createdAt: 2_000, payloadJson: JSON.stringify({ webhookId: "WHK-1", probeAttempt: 1, probeFailures: 1, nominalDelayMs: 1_000, jitterMs: -125, delayMs: 875, capped: false, nextProbeAt: 2_875, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" }) })
      tx.channelWebhooks.insertAlert({ id: "WHA-3", workspaceId: "WS-1", channelId: "CHN-1", subscriptionId: "WHK-1", kind: "probe_recovered", createdAt: 2_875, payloadJson: JSON.stringify({ webhookId: "WHK-1", probeAttempt: 2, failedProbes: 1, lastHttpStatus: 204, reason: "probe_succeeded" }) })
    })
    const alertRead = payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" }))
    expect(alertRead.isError).toBe(false)
    expect(JSON.parse(alertRead.text)).toEqual([
      { id: "WHA-3", channelId: "CHN-1", webhookId: "WHK-1", kind: "probe_recovered", at: 2_875, probeAttempt: 2, failedProbes: 1, lastHttpStatus: 204, reason: "probe_succeeded" },
      { id: "WHA-2", channelId: "CHN-1", webhookId: "WHK-1", kind: "probe_failed", at: 2_000, probeAttempt: 1, probeFailures: 1, nominalDelayMs: 1_000, jitterMs: -125, delayMs: 875, capped: false, nextProbeAt: 2_875, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" },
      { id: "WHA-1", channelId: "CHN-1", webhookId: "WHK-1", kind: "auto_disabled", at: 1_234, deliveryId: "WHK-1:1", consecutiveFailures: 1, threshold: 1, nextProbeAt: 2_345, reason: "dead_delivery" },
    ])
    expect(alertRead.text).not.toContain(rotatedValue.signingSecret)
    expect(alertRead.text).not.toContain('"secret"')
    const limitedAlerts = payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1", limit: 1 }))
    expect(limitedAlerts.isError).toBe(false)
    expect((JSON.parse(limitedAlerts.text) as { id: string }[]).map(item => item.id)).toEqual(["WHA-3"])
    expect(payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1", limit: 0 })).isError).toBe(true)
    host.setToken(host.tokens.viewer)
    const hiddenAlerts = payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" }))
    expect(hiddenAlerts.isError).toBe(true)
    host.setToken(host.tokens.owner)
    const missingReplay = payloadOf(callTool(host, "matter_channel", { action: "replayWebhookDelivery", channelId: "CHN-1", deliveryId: "WHK-1:missing" }))
    expect(missingReplay.isError).toBe(true)
    expect(missingReplay.text).toMatch(/no webhook delivery/)
    expect(payloadOf(callTool(host, "matter_channel", { action: "removeWebhook", channelId: "CHN-1", webhookId: "WHK-1" })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_channel", { action: "listWebhooks", channelId: "CHN-1" })).text).toBe("[]")
    expect(payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" })).text).toBe("[]")
    host.db.close()
  })

  it("registers dedicated alert-notification sinks and acknowledges bounded alerts owner-only through MCP", () => {
    const host = createHost()
    expect(payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "sink-ch", name: "alerts" })).isError).toBe(false)
    expect(payloadOf(callTool(host, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: "USR-3", role: "worker" })).isError).toBe(false)
    const sinkResult = payloadOf(callTool(host, "matter_channel", { action: "registerWebhook", channelId: "CHN-1", url: "https://hooks.example/alerts", purpose: "alerts" }))
    expect(sinkResult.isError).toBe(false)
    const sink = JSON.parse(sinkResult.text) as { webhook: { id: string; purpose: string; events: string[]; secret?: string }; signingSecret: string }
    expect(sink.webhook).toMatchObject({ id: "WHK-1", purpose: "alerts", events: ["*"] })
    expect(sink.webhook).not.toHaveProperty("secret")
    expect(sinkResult.text).not.toContain('"secret"')
    expect(sink.signingSecret).toMatch(/^whsec_/)
    expect(payloadOf(callTool(host, "matter_channel", { action: "registerWebhook", channelId: "CHN-1", url: "https://hooks.example/bad", purpose: "email" })).isError).toBe(true)
    expect(payloadOf(callTool(host, "matter_channel", { action: "registerWebhook", channelId: "CHN-1", url: "https://hooks.example/bad", purpose: "alerts", events: ["channel/message"] })).isError).toBe(true)
    const sinkList = JSON.parse(payloadOf(callTool(host, "matter_channel", { action: "listWebhooks", channelId: "CHN-1" })).text) as { readonly id: string; readonly purpose: string }[]
    expect(sinkList.map(hook => [hook.id, hook.purpose])).toEqual([["WHK-1", "alerts"]])
    host.db.transaction(tx => tx.channelWebhooks.insertAlert({ id: "WHA-1", workspaceId: "WS-1", channelId: "CHN-1", subscriptionId: "WHK-2", kind: "auto_disabled", createdAt: 900, payloadJson: JSON.stringify({ webhookId: "WHK-2", consecutiveFailures: 1, threshold: 1, reason: "dead_delivery" }) }))
    const before = JSON.parse(payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" })).text) as Record<string, unknown>[]
    expect(before[0]).not.toHaveProperty("acknowledgedAt")
    expect(before[0]).not.toHaveProperty("acknowledgedBy")
    host.setToken(host.tokens.worker)
    expect(payloadOf(callTool(host, "matter_channel", { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-1" })).isError).toBe(true)
    host.setToken(host.tokens.viewer)
    expect(payloadOf(callTool(host, "matter_channel", { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-1" })).isError).toBe(true)
    host.setToken(host.tokens.owner)
    const ack = payloadOf(callTool(host, "matter_channel", { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-1" }))
    expect(ack.isError).toBe(false)
    const parsedAck = JSON.parse(ack.text) as Record<string, unknown>
    expect(parsedAck).toMatchObject({ id: "WHA-1", channelId: "CHN-1", webhookId: "WHK-2", kind: "auto_disabled", at: 900, consecutiveFailures: 1, threshold: 1, reason: "dead_delivery", acknowledgedAt: 1_000, acknowledgedBy: "USR-1" })
    expect(ack.text).not.toContain(sink.signingSecret)
    const after = JSON.parse(payloadOf(callTool(host, "matter_channel", { action: "listWebhookAlerts", channelId: "CHN-1" })).text) as Record<string, unknown>[]
    expect(after[0]).toEqual(parsedAck)
    expect(payloadOf(callTool(host, "matter_channel", { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-1" })).text).toBe(ack.text)
    const missing = payloadOf(callTool(host, "matter_channel", { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-404" }))
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/no webhook alert/)
    host.db.close()
  })

  it("filters channel and handoff events out of matter_watch for non-participants", () => {
    const host = createHost()
    expect(payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "watch-ch", name: "private" })).isError).toBe(false)
    const ownerPoll = payloadOf(callTool(host, "matter_watch", { action: "poll", since: 0 }))
    expect(JSON.parse(ownerPoll.text).events.map((e: { type: string }) => e.type)).toEqual(["channel/created"])
    host.setToken(host.tokens.viewer)
    const viewerPoll = JSON.parse(payloadOf(callTool(host, "matter_watch", { action: "poll", since: 0 })).text)
    expect(viewerPoll.events).toEqual([])
    expect(viewerPoll.next).toBeGreaterThan(0)
    host.db.close()
  })

  it("exposes named multi-window quota policy and owner-only dispatcher health through matter_channel", () => {
    const host = createHost()
    const rules = [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 5, windowMs: 60_000 }]
    const created = payloadOf(callTool(host, "matter_channel", { action: "create", requestId: "named-quota", name: "named-quota", policy: { requestWindows: rules } }))
    expect(created.isError).toBe(false)
    expect(JSON.parse(created.text).policyJson).toContain('"requestWindows":[{"name":"burst","maxRequests":2,"windowMs":1000},{"name":"sustained","maxRequests":5,"windowMs":60000}]')
    expect(payloadOf(callTool(host, "matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: "USR-3", role: "worker" })).isError).toBe(false)
    const updated = payloadOf(callTool(host, "matter_channel", { action: "updatePolicy", channelId: "CHN-1", policy: { requestWindows: [{ name: "burst", maxRequests: 3, windowMs: 2_000 }] } }))
    expect(updated.isError).toBe(false)
    expect(JSON.parse(JSON.parse(updated.text).policyJson).requestWindows).toEqual([{ name: "burst", maxRequests: 3, windowMs: 2_000 }])
    const invalid = payloadOf(callTool(host, "matter_channel", { action: "updatePolicy", channelId: "CHN-1", policy: { requestWindows: [{ name: "burst", maxRequests: 0, windowMs: 2_000 }] } }))
    expect(invalid.isError).toBe(true)
    expect(invalid.text).toMatch(/maxRequests must be a positive integer/)
    const health = payloadOf(callTool(host, "matter_channel", { action: "dispatcherHealth", channelId: "CHN-1" }))
    expect(health.isError).toBe(false)
    expect(JSON.parse(health.text)).toEqual({ state: "unclaimed", observedAt: 1_000, remainingMs: 0 })
    const cleared = payloadOf(callTool(host, "matter_channel", { action: "updatePolicy", channelId: "CHN-1", policy: { requestWindows: null } }))
    expect(cleared.isError).toBe(false)
    expect(JSON.parse(JSON.parse(cleared.text).policyJson)).not.toHaveProperty("requestWindows")
    host.setToken(host.tokens.worker)
    const denied = payloadOf(callTool(host, "matter_channel", { action: "dispatcherHealth", channelId: "CHN-1" }))
    expect(denied.isError).toBe(true)
    expect(denied.text).toMatch(/only a channel owner/)
    host.setToken(host.tokens.viewer)
    const viewerDenied = payloadOf(callTool(host, "matter_channel", { action: "dispatcherHealth", channelId: "CHN-1" }))
    expect(viewerDenied.isError).toBe(true)
    expect(viewerDenied.text).toMatch(/channel\.manage/)
    host.setToken(host.tokens.readOnly)
    const readOnlyDenied = payloadOf(callTool(host, "matter_channel", { action: "updatePolicy", channelId: "CHN-1", policy: { requestWindows: null } }))
    expect(readOnlyDenied.isError).toBe(true)
    expect(readOnlyDenied.text).toMatch(/channel\.manage/)
    host.db.close()
  })

})
