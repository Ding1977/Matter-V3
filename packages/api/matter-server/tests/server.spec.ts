import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"
import { addMember, bootstrap, issueToken, revokeToken } from "../src/admin.ts"
import { createEndpoints } from "../src/routes.ts"
import { actionOfEndpoint, mappedEndpoints } from "@matter/authorize"

const dirs: string[] = []
const servers: RunningMatterServer[] = []

interface Seeded {
  readonly dir: string
  readonly dbFile: string
  readonly ownerToken: string
  readonly memberToken: string
  readonly viewerToken: string
  readonly viewerTokenId: string
}

function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-server-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  const member = issueToken({ dbFile, workspaceId: "WS-1", login: "member@example.com" })
  const viewer = issueToken({ dbFile, workspaceId: "WS-1", login: "viewer@example.com" })
  return { dir, dbFile, ownerToken: owner.token, memberToken: member.token, viewerToken: viewer.token, viewerTokenId: viewer.tokenId }
}

async function serve(seeded: Seeded): Promise<RunningMatterServer> {
  const server = await startMatterServer({ host: "127.0.0.1", port: 0, dbFile: seeded.dbFile, workspaceId: "WS-1", now: () => 1_000 })
  servers.push(server)
  return server
}

async function call(server: RunningMatterServer, token: string | undefined, endpoint: string, args: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ args }),
  })
  const text = await response.text()
  return { status: response.status, body: JSON.parse(text) as unknown }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("standalone Matter server", () => {
  it("answers health, rejects missing/invalid tokens and unknown endpoints", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const health = await fetch(`${server.url}/healthz`)
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })
    const missing = await call(server, undefined, "matterIssues/list", {})
    expect(missing.status).toBe(401)
    expect(missing.body).toMatchObject({ ok: false, error: { code: "identity/unauthorized" } })
    const bad = await call(server, "nope", "matterIssues/list", {})
    expect(bad.status).toBe(401)
    const unknown = await fetch(`${server.url}/api/matterIssues/nope`, { method: "POST", headers: { authorization: `Bearer ${seeded.ownerToken}` }, body: "{\"args\":{}}" })
    expect(unknown.status).toBe(404)
    const wrongMethod = await fetch(`${server.url}/api/matterIssues/list`, { headers: { authorization: `Bearer ${seeded.ownerToken}` } })
    expect(wrongMethod.status).toBe(405)
  })

  it("lets a member create and read projects, issues, documents and references", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const project = await call(server, seeded.memberToken, "matterProjects/create", { request: { requestId: "p1", title: "Alpha", key: "ALP" } })
    expect(project.status).toBe(200)
    expect(project.body).toMatchObject({ ok: true, value: { key: "ALP", status: "planned" } })
    const issue = await call(server, seeded.memberToken, "matterIssues/create", { request: { requestId: "i1", title: "First issue", issueType: "task" } })
    expect(issue.body).toMatchObject({ ok: true, value: { id: "ISS-1", title: "First issue" } })
    const doc = await call(server, seeded.memberToken, "matterDocuments/create", { request: { requestId: "d1", kind: "doc", source: "matter", title: "Handbook" } })
    expect(doc.body).toMatchObject({ ok: true, value: { title: "Handbook" } })
    expect(doc.body.value.id).toMatch(/^DOC-/)
    const tree = await call(server, seeded.viewerToken, "matterDocuments/tree", {})
    expect(tree.body.ok).toBe(true)
    expect(tree.body.value.length).toBeGreaterThanOrEqual(1)
    const refs = await call(server, seeded.viewerToken, "matterReferences/issueReferences", { issueId: "ISS-1" })
    expect(refs.body).toMatchObject({ ok: true, value: { status: "ok", id: "ISS-1" } })
    const list = await call(server, seeded.viewerToken, "matterIssues/list", {})
    expect(list.body.value.map((item: { id: string }) => item.id)).toEqual(["ISS-1"])
  })

  it("creates, stores and deletes custom issue properties over HTTP", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const issue = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Custom", issueType: "task" },
    })
    const property = await call(server, seeded.memberToken, "matterIssues/createProperty", {
      request: { name: "风险", type: "select", options: ["高", "低"] },
    })
    expect(property.status).toBe(200)
    expect(property.body).toMatchObject({
      ok: true,
      value: { id: "PRP-1", name: "风险", type: "select", options: ["高", "低"] },
    })
    const checkbox = await call(server, seeded.memberToken, "matterIssues/createProperty", {
      request: { name: "已审核", type: "checkbox" },
    })
    expect(checkbox.status).toBe(200)
    expect(checkbox.body).toMatchObject({ ok: true, value: { id: "PRP-2", name: "已审核", type: "checkbox" } })
    const list = await call(server, seeded.viewerToken, "matterIssues/listProperties", {})
    expect(list.body).toMatchObject({ ok: true, value: [{ id: "PRP-1" }, { id: "PRP-2" }] })
    const denied = await call(server, seeded.viewerToken, "matterIssues/createProperty", {
      request: { name: "只读", type: "text" },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied" } })

    const updated = await call(server, seeded.memberToken, "matterIssues/update", {
      request: { issueId: issue.body.value.id, baseRev: 1, patch: { customFields: { "PRP-1": "高", "PRP-2": true } } },
    })
    expect(updated.body).toMatchObject({ ok: true, value: { customFields: { "PRP-1": "高", "PRP-2": true } } })
    const invalidValue = await call(server, seeded.memberToken, "matterIssues/update", {
      request: { issueId: issue.body.value.id, baseRev: 2, patch: { customFields: { "PRP-1": 7 } } },
    })
    expect(invalidValue.body).toMatchObject({ ok: false, error: { code: "gateway/bad-request" } })
    const invalidShape = await call(server, seeded.memberToken, "matterIssues/createProperty", {
      request: { name: "X", type: "formula" },
    })
    expect(invalidShape.body).toMatchObject({ ok: false, error: { code: "http/invalid-request" } })
    const updatedProperty = await call(server, seeded.memberToken, "matterIssues/updateProperty", {
      request: { propertyId: "PRP-2", type: "url" },
    })
    expect(updatedProperty.body).toMatchObject({ ok: true, value: { id: "PRP-2", type: "url", options: [] } })

    const deleted = await call(server, seeded.memberToken, "matterIssues/deleteProperty", {
      request: { propertyId: "PRP-1" },
    })
    expect(deleted.status).toBe(200)
    expect(deleted.body.ok).toBe(true)
    const detail = await call(server, seeded.viewerToken, "matterIssues/get", { issueId: issue.body.value.id })
    expect(detail.body.value.issue.customFields).toBeUndefined()
  })

  it("enforces viewer read-only policy and deny-by-default delete actions", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const denied = await call(server, seeded.viewerToken, "matterIssues/create", { request: { requestId: "i1", title: "No", issueType: "task" } })
    expect(denied.status).toBe(200)
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "issue.write" } } })
    const memberProject = await call(server, seeded.memberToken, "matterProjects/create", { request: { requestId: "p1", title: "Alpha" } })
    expect(memberProject.body.ok).toBe(true)
    const memberTrash = await call(server, seeded.memberToken, "matterIssues/trash", { issueId: "ISS-1" })
    expect(memberTrash.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "entity.deleteAny" } } })
    const ownerIssue = await call(server, seeded.ownerToken, "matterIssues/create", { request: { requestId: "i2", title: "Owner item", issueType: "task" } })
    expect(ownerIssue.body.ok).toBe(true)
    const ownerTrash = await call(server, seeded.ownerToken, "matterIssues/trash", { issueId: ownerIssue.body.value.id })
    expect(ownerTrash.body).toMatchObject({ ok: true, value: { id: "ISS-1" } })
  })

  it("narrows personal token permissions by scope", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const readOnly = server.identity.createPersonalToken({
      requestId: "scoped-read", userId: "USR-2", name: "read-only", scopes: ["resource.view"],
    })
    const read = await call(server, readOnly.token, "matterIssues/list", {})
    expect(read.body).toMatchObject({ ok: true })
    const write = await call(server, readOnly.token, "matterIssues/create", {
      request: { requestId: "scoped-1", title: "No", issueType: "task" },
    })
    expect(write.body).toMatchObject({
      ok: false,
      error: { code: "remote-access/denied", details: { action: "issue.write", reason: "scope" } },
    })
    const after = await call(server, seeded.memberToken, "matterIssues/list", {})
    expect(after.body).toMatchObject({ ok: true, value: [] })

    const capabilityOnly = server.identity.createPersonalToken({
      requestId: "scoped-worker", userId: "USR-2", name: "worker", scopes: ["channel.work"],
    })
    const deniedRead = await call(server, capabilityOnly.token, "matterIssues/list", {})
    expect(deniedRead.body).toMatchObject({
      ok: false,
      error: { code: "remote-access/denied", details: { action: "resource.view", reason: "scope" } },
    })
  })

  it("maps domain conflicts and validation errors into envelopes", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const created = await call(server, seeded.memberToken, "matterProjects/create", { request: { requestId: "p1", title: "Alpha" } })
    const stale = await call(server, seeded.memberToken, "matterProjects/update", {
      request: { projectId: created.body.value.id, baseRev: 99, patch: { title: "Stale" } },
    })
    expect(stale.status).toBe(200)
    expect(stale.body).toMatchObject({ ok: false, error: { code: "project/conflict", details: { projectId: created.body.value.id, rev: 1 } } })
    const invalidArgs = await call(server, seeded.memberToken, "matterIssues/create", { request: { requestId: "i1", issueType: "task" } })
    expect(invalidArgs.status).toBe(200)
    expect(invalidArgs.body).toMatchObject({ ok: false, error: { code: "http/invalid-request" } })
    const unknownField = await call(server, seeded.memberToken, "matterIssues/list", { extra: 1 })
    expect(unknownField.body).toMatchObject({ ok: false, error: { code: "http/invalid-request" } })
    const badJson = await fetch(`${server.url}/api/matterIssues/list`, {
      method: "POST",
      headers: { authorization: `Bearer ${seeded.memberToken}`, "content-type": "application/json" },
      body: "{not json",
    })
    expect(badJson.status).toBe(400)
    expect(await badJson.json()).toMatchObject({ ok: false, error: { code: "http/invalid-request" } })
  })

  it("stops accepting a token immediately after revocation", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    expect((await call(server, seeded.viewerToken, "matterIssues/list", {})).status).toBe(200)
    await server.close()
    servers.splice(servers.indexOf(server), 1)
    expect(revokeToken({ dbFile: seeded.dbFile, workspaceId: "WS-1", login: "viewer@example.com", tokenId: seeded.viewerTokenId })).toBe(true)
    const restarted = await serve(seeded)
    const revoked = await call(restarted, seeded.viewerToken, "matterIssues/list", {})
    expect(revoked.status).toBe(401)
  })

  it("streams SSE frames to an authenticated bearer client", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    await call(server, seeded.memberToken, "matterIssues/create", { request: { requestId: "i1", title: "Streamed", issueType: "task" } })
    const controller = new AbortController()
    const response = await fetch(`${server.url}/api/v1/events?since=0`, {
      headers: { authorization: `Bearer ${seeded.viewerToken}` },
      signal: controller.signal,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    const reader = response.body?.getReader()
    expect(reader).toBeDefined()
    let text = ""
    const deadline = Date.now() + 5_000
    while (!text.includes("matterIssues") && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader!.read(),
        new Promise<{ done: true; value?: undefined }>((resolve) => setTimeout(() => resolve({ done: true }), 1_000)),
      ])
      if (chunk.done) break
      text += new TextDecoder().decode(chunk.value)
    }
    controller.abort()
    expect(text).toContain("data: ")
    expect(text).toContain("issue/created")
    const unauth = await fetch(`${server.url}/api/v1/events?since=0`)
    expect(unauth.status).toBe(401)
  })

  it("serves browser setup/login/password, auth CORS preflight and /channels on the same service", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-server-auth-"))
    dirs.push(dir)
    const dbFile = join(dir, "matter.sqlite")
    const server = await startMatterServer({
      host: "127.0.0.1", port: 0, dbFile, workspaceId: "WS-1", allowedOrigins: ["dsh-app://app"],
    })
    servers.push(server)
    const pre = await fetch(`${server.url}/matter/auth/login`, {
      method: "OPTIONS", headers: { origin: "dsh-app://app", "access-control-request-method": "POST" },
    })
    expect(pre.status).toBe(204)
    expect(pre.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    expect(pre.headers.get("access-control-allow-credentials")).toBe("true")
    const evil = await fetch(`${server.url}/matter/auth/login`, {
      method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    })
    expect(evil.status).toBe(403)
    const setup = await fetch(`${server.url}/matter/auth/setup`, {
      method: "POST", headers: { "content-type": "application/json", origin: "dsh-app://app" },
      body: JSON.stringify({ email: "owner@example.com", name: "Owner", password: "owner-pass-123" }),
    })
    expect(setup.status).toBe(201)
    expect(setup.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    const cookie = setup.headers.getSetCookie().map(part => part.split(";")[0]).filter(part => part !== "").join("; ")
    const me = await fetch(`${server.url}/matter/auth/me`, { headers: { cookie, origin: "dsh-app://app" } })
    expect(await me.json()).toEqual({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })
    const short = await fetch(`${server.url}/matter/auth/password`, {
      method: "POST", headers: { "content-type": "application/json", cookie, origin: "dsh-app://app", "x-matter-csrf": decodeURIComponent(/matter_csrf=([^;]+)/.exec(cookie)?.[1] ?? "") },
      body: JSON.stringify({ currentPassword: "owner-pass-123", password: "short" }),
    })
    expect(short.status).toBe(400)
    const channelsPage = await fetch(`${server.url}/channels`)
    expect(channelsPage.status).toBe(200)
    expect(channelsPage.headers.get("content-type")).toContain("text/html")
  })

  it("enforces a single writer lock per database", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    await expect(startMatterServer({ host: "127.0.0.1", port: 0, dbFile: seeded.dbFile, workspaceId: "WS-1" })).rejects.toThrow(/already running/)
    await expect(Promise.resolve().then(() => issueToken({ dbFile: seeded.dbFile, workspaceId: "WS-1", login: "owner@example.com" }))).rejects.toThrow(/running/)
  })

  it("accepts bot timeline writes over HTTP, returns issue/not-found and denies viewers with remote-access/denied", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const issue = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Bot timeline", issueType: "task" },
    })
    const issueId = issue.body.value.id as string
    const step = {
      sourceKind: "dsh-todo", sourceId: "sess-1:1:0", content: "实现", status: "active",
      sessionId: "sess-1", seq: 3, index: 0, at: 1_000,
    }
    const written = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "bt-1", issueId, sourceKind: "dsh-todo", sourceId: "sess-1:1:0",
        event: "bots/step", actorId: "dsh:sess-1", payload: step,
      },
    })
    expect(written.body).toMatchObject({ ok: true, value: { duplicate: false, item: { eventType: "bots/step" } } })
    const replay = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "bt-2", issueId, sourceKind: "dsh-todo", sourceId: "sess-1:1:0",
        event: "bots/step", actorId: "dsh:sess-1", payload: step,
      },
    })
    expect(replay.body).toMatchObject({ ok: true, value: { duplicate: true } })
    const activity = await call(server, seeded.viewerToken, "matterIssues/getActivity", {
      request: { issueId, limit: 10 },
    })
    expect(activity.body.value.items.map((item: { eventType: string }) => item.eventType)).toEqual(["bots/step", "issue/created"])
    const missing = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "bt-3", issueId: "ISS-404", sourceKind: "dsh-todo", sourceId: "sess-1:1:0",
        event: "bots/step", payload: step,
      },
    })
    expect(missing.body).toMatchObject({ ok: false, error: { code: "issue/not-found" } })
    const denied = await call(server, seeded.viewerToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "bt-4", issueId, sourceKind: "dsh-todo", sourceId: "sess-1:1:0",
        event: "bots/step", payload: step,
      },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "issue.write" } } })
    const forbiddenKey = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "bt-5", issueId, sourceKind: "dsh-todo", sourceId: "sess-1:1:1",
        event: "bots/step", payload: { ...step, transcript: "raw" },
      },
    })
    expect(forbiddenKey.body).toMatchObject({ ok: false, error: { code: "issue/invalid" } })
  })

  it("serves bots/ask/state/answer over HTTP with owner-only answerAsk and listBotStates", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const issue = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Bot ask", issueType: "task" },
    })
    const issueId = issue.body.value.id as string
    const state = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "st-1", issueId, sourceKind: "dsh-bot-state", sourceId: "sess:st:1",
        event: "bots/state", actorId: "dsh:bot-1", at: 1_000,
        payload: { state: "needs_you", by: "vela", since: 1_000 },
      },
    })
    expect(state.body).toMatchObject({ ok: true, value: { duplicate: false, item: { eventType: "bots/state" } } })
    const ask = await call(server, seeded.memberToken, "matterIssues/appendBotTimeline", {
      request: {
        requestId: "ask-1", issueId, sourceKind: "dsh-bot-ask", sourceId: "ask-1",
        event: "bots/ask", actorId: "dsh:bot-1", at: 2_000,
        payload: {
          askId: "ask-1", question: "周四还是周五？",
          options: [{ key: "thu", label: "周四" }, { key: "fri", label: "周五" }],
          recommendedKey: "thu", multi: false, askFreeText: true, askedBy: "vela", askedAt: 2_000,
        },
      },
    })
    expect(ask.body).toMatchObject({ ok: true, value: { item: { kind: "ask", eventType: "bots/ask" } } })
    const activity = await call(server, seeded.viewerToken, "matterIssues/getActivity", { request: { issueId, limit: 10 } })
    expect(activity.body.value.items[0]).toMatchObject({ kind: "ask", eventType: "bots/ask" })
    expect(JSON.parse(activity.body.value.items[0].payloadJson)).toMatchObject({
      question: "周四还是周五？",
      steps: [{ question: "周四", recommended: true }, { question: "周五" }],
      total: 1,
      answeredCount: 0,
      state: "open",
    })
    const states = await call(server, seeded.viewerToken, "matterIssues/listBotStates", {})
    expect(states.body).toMatchObject({
      ok: true,
      value: [{ issueId, issueTitle: "Bot ask", state: "needs_you", ask: { askId: "ask-1" } }],
    })
    const denied = await call(server, seeded.memberToken, "matterIssues/answerAsk", {
      request: { requestId: "ans-1", issueId, askId: "ask-1", choices: ["thu"] },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "issue/forbidden" } })
    const answered = await call(server, seeded.ownerToken, "matterIssues/answerAsk", {
      request: { requestId: "ans-2", issueId, askId: "ask-1", choices: ["thu"], text: "顺便发版" },
    })
    expect(answered.body).toMatchObject({ ok: true, value: { ok: true, duplicate: false, answeredAt: expect.any(Number) } })
    const duplicate = await call(server, seeded.ownerToken, "matterIssues/answerAsk", {
      request: { requestId: "ans-3", issueId, askId: "ask-1", choices: ["fri"] },
    })
    expect(duplicate.body).toMatchObject({ ok: true, value: { ok: false, code: "ask-already-answered", duplicate: true } })
    const after = await call(server, seeded.viewerToken, "matterIssues/listBotStates", {})
    expect(after.body.value[0]).toMatchObject({ state: "working", issueId })
    expect(after.body.value[0].ask).toBeUndefined()
    const missing = await call(server, seeded.ownerToken, "matterIssues/answerAsk", {
      request: { requestId: "ans-4", issueId, askId: "ask-404", choices: ["thu"] },
    })
    expect(missing.body).toMatchObject({ ok: false, error: { code: "issue/invalid", details: { field: "askId", reason: "ask-not-found" } } })
    const viewerDenied = await call(server, seeded.viewerToken, "matterIssues/answerAsk", {
      request: { requestId: "ans-5", issueId, askId: "ask-1", choices: ["thu"] },
    })
    expect(viewerDenied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "issue.write" } } })
  })

  it("mirrors every controller Remote endpoint except the SSE stream", async () => {
    const root = join(import.meta.dirname, "..", "..", "..", "..")
    const declared: string[] = []
    for (const name of ["project-controller", "issue-controller", "document-controller", "realtime-controller", "references-controller", "identity-controller", "team-controller", "agent-channel-controller", "comment-controller"]) {
      const source = readFileSync(join(root, "packages", "api", name, "src", "remote.ts"), "utf8")
      const namespace = /super\(ctx, "([^"]+)"\)/.exec(source)?.[1] ?? ""
      for (const match of source.matchAll(/@Remote\("([^"]+)"\)/g)) declared.push(`${namespace}/${match[1] ?? ""}`)
      for (const match of source.matchAll(/@Remote\(\{\s*mode:\s*"stream"\s*\}\)\s*\n\s*(?:async\s+)?\*?([A-Za-z0-9_]+)/g)) {
        declared.push(`${namespace}/${match[1] ?? ""}`)
      }
    }
    const dir = mkdtempSync(join(tmpdir(), "matter-server-parity-"))
    dirs.push(dir)
    const seeded = seed()
    const server = await serve(seeded)
    const registered = createEndpoints({ db: server.db, identity: server.identity, workspaceId: "WS-1", now: Date.now }).map(item => item.endpoint)
    const streamed = declared.filter(endpoint => actionOfEndpoint(endpoint) !== undefined && endpoint === "matterEvents/follow")
    expect(streamed).toEqual(["matterEvents/follow"])
    expect([...registered].sort()).toEqual(declared.filter(endpoint => endpoint !== "matterEvents/follow").sort())
    expect([...registered, ...streamed].sort()).toEqual([...mappedEndpoints()].sort())
  })
})
