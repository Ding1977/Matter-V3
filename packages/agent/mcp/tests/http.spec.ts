import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { execFileSync } from "node:child_process"
import { request as httpsRequest } from "node:https"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import { createMatterHttpServer, createMatterHttpsServer } from "../src/http.ts"

const dirs: string[] = []
const servers: ReturnType<typeof createMatterHttpServer>[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function host(options: { readonly allowedOrigins?: readonly string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "matter-http-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret-pass-123" })
  const owner = identity.createPersonalToken({ requestId: "ot", userId: "USR-1", name: "owner-model", scopes: ["channel.read", "channel.post", "channel.manage"] })
  const ownerReadOnly = identity.createPersonalToken({ requestId: "ort", userId: "USR-1", name: "owner-observe", scopes: ["channel.read"] })
  const worker = identity.addMember({ requestId: "wm", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const workerPat = identity.createPersonalToken({ requestId: "wt", userId: worker.userId, name: "worker-host", scopes: ["channel.work"] })
  const readOnly = identity.createPersonalToken({ requestId: "rt", userId: worker.userId, name: "observe", scopes: ["channel.read"] })
  const server = createMatterHttpServer({ db, workspaceId: "WS-1", ...options })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const post = async (path: string, token: string | undefined, body: unknown) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() as Record<string, unknown> }
  }
  const rpc = async (token: string, body: Record<string, unknown>) => {
    const response = await post("/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: body } })
    const result = response.body.result as { isError?: boolean; content?: { text?: string }[] }
    return { status: response.status, isError: result?.isError === true, text: result?.content?.[0]?.text ?? "" }
  }
  return {
    db, identity, base, post, rpc, owner: owner.token, ownerTokenId: owner.tokenId, ownerReadOnly: ownerReadOnly.token,
    workerPat: workerPat.token, readOnly: readOnly.token, readOnlyTokenId: readOnly.tokenId, workerId: worker.userId,
  }
}

interface SseFrame { readonly seq: number; readonly type: string; readonly channelId: string; readonly payload: Record<string, unknown> }
function openSse(base: string, credential: string | Readonly<Record<string, string>>, since: number) {
  const controller = new AbortController()
  const auth = typeof credential === "string" ? { authorization: `Bearer ${credential}` } : credential
  const response = fetch(`${base}/api/v1/agent-channels/events?since=${String(since)}`, { headers: { accept: "text/event-stream", ...auth }, signal: controller.signal })
  const state = { buffer: "", frames: [] as SseFrame[], ready: false }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const consume = async (until: (frames: readonly SseFrame[]) => boolean, timeoutMs = 5_000): Promise<readonly SseFrame[]> => {
    const responseValue = await response
    if (reader === undefined) reader = responseValue.body!.getReader()
    const decoder = new TextDecoder()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`SSE timeout; received ${JSON.stringify(state.frames)}`)), timeoutMs) })
    try {
      while (!until(state.frames)) {
        const result = await Promise.race([reader.read(), timeout])
        if (result.done) throw new Error("SSE ended before expected event")
        state.buffer += decoder.decode(result.value, { stream: true })
        let boundary = state.buffer.indexOf("\n\n")
        while (boundary >= 0) {
          const block = state.buffer.slice(0, boundary); state.buffer = state.buffer.slice(boundary + 2)
          if (block.includes("event: ready")) state.ready = true
          if (block.includes("event: channel-event")) {
            const data = block.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n")
            state.frames.push(JSON.parse(data) as SseFrame)
          }
          boundary = state.buffer.indexOf("\n\n")
        }
      }
      return state.frames
    } finally { if (timer !== undefined) clearTimeout(timer) }
  }
  return { controller, response, state, consume }
}

describe("Matter authenticated HTTP surfaces", () => {
  it("serves per-request authenticated MCP and a scope-separated worker RPC for full lease lifecycle", async () => {
    const h = await host()
    expect((await h.rpc(h.owner, { action: "create", requestId: "ch", name: "lan-pair" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "post", requestId: "m1", channelId: "CHN-1", bodyMd: "owner hello" })).isError).toBe(false)
    const requested = await h.rpc(h.owner, { action: "request", requestId: "r1", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "worker do this" })
    expect(requested.isError).toBe(false)
    expect(JSON.parse(requested.text)).toMatchObject({ handoff: { id: "DSP-1", assigneeId: h.workerId } })

    // Model MCP no longer exposes lease controls even to a writer token.
    const viaModel = await h.rpc(h.workerPat, { action: "accept", requestId: "bad", handoffId: "DSP-1" })
    expect(viaModel.isError).toBe(true)
    expect(viaModel.text).toMatch(/unknown action/)

    const tokenless = await h.post("/api/v1/agent-worker", undefined, { operation: "inbox" })
    expect(tokenless.status).toBe(401)
    expect((await h.post("/api/v1/agent-worker", h.readOnly, { operation: "inbox" })).status).toBe(403)
    expect((await h.post("/api/v1/agent-worker", h.owner, { operation: "inbox" })).status).toBe(403)

    const registered = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "registerWorker", runtime: "http-test" })
    expect(registered.status).toBe(200)
    expect(registered.body.result).toMatchObject({ memberId: h.workerId, runtime: "http-test" })
    const workerBeat = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "heartbeatWorker" })
    expect(workerBeat.status).toBe(200)
    const detailWithWorkers = await fetch(`${h.base}/api/v1/agent-channels/CHN-1`, { headers: { authorization: `Bearer ${h.owner}` } })
    expect(await detailWithWorkers.json()).toMatchObject({ ok: true, result: { workers: [expect.objectContaining({ memberId: h.workerId, name: "Agent", kind: "agent", runtime: "http-test", online: true })] } })
    const inbox = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "inbox" })
    expect(inbox.status).toBe(200)
    expect((inbox.body.result as { id: string }[]).map(x => x.id)).toEqual(["DSP-1"])
    const read = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "readMessages", channelId: "CHN-1" })
    expect((read.body.result as { bodyMd: string }[]).map(x => x.bodyMd)).toEqual(["owner hello", "worker do this"])
    const accepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "a1", handoffId: "DSP-1" })
    expect(accepted.body.result).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })
    const leaseVersion = (accepted.body.result as { leaseVersion: number }).leaseVersion
    const beat = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "heartbeat", handoffId: "DSP-1", leaseVersion })
    expect(beat.status).toBe(200)
    const stale = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "complete", requestId: "stale", handoffId: "DSP-1", leaseVersion: 999, bodyMd: "wrong lease" })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: "channel/lease-invalid" })
    const complete = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "complete", requestId: "c1", handoffId: "DSP-1", leaseVersion, bodyMd: "worker completed over LAN RPC" })
    expect(complete.body).toMatchObject({ ok: true, result: { handoff: { status: "completed", resultMessageId: "MSG-3" }, message: { bodyMd: "worker completed over LAN RPC" } } })
    const after = JSON.parse((await h.rpc(h.owner, { action: "read", channelId: "CHN-1", since: 0 })).text) as { messages: { kind: string; bodyMd: string }[] }
    expect(after.messages.map(m => [m.kind, m.bodyMd])).toContainEqual(["result", "worker completed over LAN RPC"])
    expect((await h.rpc(h.owner, { action: "inbox" })).isError).toBe(true)
  })

  it("returns paused as 409 on worker claim, exposes pausedAt in reads, and resumes queued work", async () => {
    const h = await host()
    expect((await h.rpc(h.owner, { action: "create", requestId: "gov-ch", name: "governed" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "request", requestId: "gov-work", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "queued work" })).isError).toBe(false)
    const paused = await h.rpc(h.owner, { action: "pause", channelId: "CHN-1" })
    expect(paused.isError).toBe(false)
    const detail = await fetch(h.base + "/api/v1/agent-channels/CHN-1", { headers: { authorization: `Bearer ${h.owner}` } }).then(r => r.json() as Promise<{ result: { channel: { pausedAt?: number } } }>)
    expect(detail.result.channel.pausedAt).toBeTypeOf("number")
    const inbox = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "inbox" })
    expect(inbox.body.result).toEqual([])
    const blocked = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "blocked-accept", handoffId: "DSP-1" })
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatchObject({ code: "channel/paused" })
    const resumed = await h.rpc(h.owner, { action: "resume", channelId: "CHN-1" })
    expect(resumed.isError).toBe(false)
    const accepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "after-resume", handoffId: "DSP-1" })
    expect(accepted.status).toBe(200)
    expect(accepted.body.result).toMatchObject({ status: "leased", attemptCount: 1 })
  })

  it("releases an unexecuted worker lease over RPC only for the assignee with channel.work scope", async () => {
    const h = await host()
    expect((await h.rpc(h.owner, { action: "create", requestId: "release-ch", name: "release-rpc" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "request", requestId: "release-req", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "release before execute" })).isError).toBe(false)
    const accepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "release-a1", handoffId: "DSP-1" })
    expect(accepted.body.result).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 1 })

    const foreignWorker = h.identity.createPersonalToken({ requestId: "foreign-worker", userId: "USR-1", name: "foreign-host", scopes: ["channel.work"] }).token
    const missingScope = await h.post("/api/v1/agent-worker", h.readOnly, { operation: "release", requestId: "rel-no-scope", handoffId: "DSP-1", leaseVersion: 1 })
    expect(missingScope.status).toBe(403)
    const nonAssignee = await h.post("/api/v1/agent-worker", foreignWorker, { operation: "release", requestId: "rel-non-assignee", handoffId: "DSP-1", leaseVersion: 1 })
    expect(nonAssignee.status).toBe(403)
    expect(nonAssignee.body.error).toMatchObject({ code: "channel/forbidden" })
    const wrongLease = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "release", requestId: "rel-wrong-lease", handoffId: "DSP-1", leaseVersion: 99 })
    expect(wrongLease.status).toBe(409)
    expect(wrongLease.body.error).toMatchObject({ code: "channel/lease-invalid" })

    const released = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "release", requestId: "rel-1", handoffId: "DSP-1", leaseVersion: 1 })
    expect(released.status).toBe(200)
    expect(released.body.result).toMatchObject({ status: "queued", attemptCount: 0, leaseVersion: 1 })
    expect((released.body.result as { leaseExpiresAt?: number }).leaseExpiresAt).toBeUndefined()
    const inbox = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "inbox" })
    expect((inbox.body.result as { id: string }[]).map(item => item.id)).toEqual(["DSP-1"])
    const reaccepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "release-a2", handoffId: "DSP-1" })
    expect(reaccepted.body.result).toMatchObject({ status: "leased", attemptCount: 1, leaseVersion: 2 })
  })

  it("enforces exact CORS allowlists on preflight/SSE and channel.read scope on the event stream", async () => {
    const h = await host({ allowedOrigins: ["dsh-app://app"] })
    const preflight = await fetch(h.base + "/api/v1/agent-channels/events", { method: "OPTIONS", headers: { origin: "dsh-app://app", "access-control-request-method": "GET", "access-control-request-headers": "authorization" } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true")
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization")
    expect(preflight.headers.get("access-control-allow-headers")).toContain("x-matter-csrf")
    expect(preflight.headers.get("vary")).toBe("Origin")
    const denied = await fetch(h.base + "/api/v1/agent-channels", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } })
    expect(denied.status).toBe(403)
    expect(denied.headers.get("access-control-allow-origin")).toBeNull()
    const allowedGet = await fetch(h.base + "/api/v1/agent-channels", { headers: { origin: "dsh-app://app", authorization: `Bearer ${h.owner}` } })
    expect(allowedGet.status).toBe(200)
    expect(allowedGet.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    const noScope = await fetch(h.base + "/api/v1/agent-channels/events?since=0", { headers: { origin: "dsh-app://app", authorization: `Bearer ${h.workerPat}` } })
    expect(noScope.status).toBe(403)
    expect(noScope.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    expect(await noScope.json()).toMatchObject({ ok: false, error: { code: "forbidden" } })
    const unauthorized = await fetch(h.base + "/api/v1/agent-channels/events?since=0")
    expect(unauthorized.status).toBe(401)
  })

  it("pushes participant-only channel events to two readers and resumes a dropped reader from its last event seq", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "sse-ch", name: "public" })
    await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })
    const startSeq = h.db.read(tx => tx.outbox.head())
    const owner = openSse(h.base, h.owner, startSeq)
    const worker = openSse(h.base, h.readOnly, startSeq)
    const [ownerResponse, workerResponse] = await Promise.all([owner.response, worker.response])
    expect(ownerResponse.status).toBe(200); expect(ownerResponse.headers.get("content-type")).toContain("text/event-stream")
    expect(workerResponse.status).toBe(200)
    const msg1 = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-m1", channelId: "CHN-1", bodyMd: "SECRET-STREAM-BODY-1" })).text) as { id: string }
    const ownerFrames = await owner.consume(frames => frames.some(f => f.type === "channel/message" && f.payload["messageId"] === msg1.id))
    const workerFrames = await worker.consume(frames => frames.some(f => f.type === "channel/message" && f.payload["messageId"] === msg1.id))
    const firstOwner = ownerFrames.find(f => f.payload["messageId"] === msg1.id)!
    const firstWorker = workerFrames.find(f => f.payload["messageId"] === msg1.id)!
    expect(firstOwner).toEqual(firstWorker)
    expect(firstOwner).toMatchObject({ type: "channel/message", channelId: "CHN-1", payload: { messageId: msg1.id, seq: 1, kind: "message", senderId: "USR-1" } })
    expect(JSON.stringify([ownerFrames, workerFrames])).not.toContain("SECRET-STREAM-BODY-1")
    expect(JSON.stringify([ownerFrames, workerFrames])).not.toContain(h.owner)
    // Drop the worker reader at its last event seq.
    worker.controller.abort()
    await new Promise(resolve => setTimeout(resolve, 30))
    // Owner creates a private second channel; worker is not a participant and must never receive its events.
    expect((await h.rpc(h.owner, { action: "create", requestId: "sse-private", name: "private" })).isError).toBe(false)
    await owner.consume(frames => frames.some(f => f.type === "channel/created" && f.channelId === "CHN-2"))
    const msg2 = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-m2", channelId: "CHN-1", bodyMd: "SECRET-STREAM-BODY-2" })).text) as { id: string }
    await owner.consume(frames => frames.some(f => f.payload["messageId"] === msg2.id))
    owner.controller.abort()
    // Reconnect with since=last received seq: backlog includes private CHN-2 event, but only CHN-1 msg2 is delivered.
    const resumed = openSse(h.base, h.readOnly, firstWorker.seq)
    expect((await resumed.response).status).toBe(200)
    const resumedFrames = await resumed.consume(frames => frames.some(f => f.payload["messageId"] === msg2.id))
    resumed.controller.abort()
    expect(resumedFrames.some(f => f.channelId === "CHN-2")).toBe(false)
    expect(resumedFrames.find(f => f.payload["messageId"] === msg2.id)).toMatchObject({ seq: msg2.id === "" ? -1 : expect.any(Number), type: "channel/message", channelId: "CHN-1", payload: { messageId: msg2.id, seq: 2 } })
    expect(resumedFrames.filter(f => f.payload["messageId"] === msg1.id)).toEqual([])
    expect(resumedFrames.every(f => f.seq > firstWorker.seq)).toBe(true)
  })

  it("revalidates the SSE token on every tick and closes the stream after revocation", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "sse-revoke-ch", name: "revoke-stream" })
    await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })
    const startSeq = h.db.read(tx => tx.outbox.head())
    const stream = openSse(h.base, h.readOnly, startSeq)
    expect((await stream.response).status).toBe(200)
    const first = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-revoke-m1", channelId: "CHN-1", bodyMd: "before revoke" })).text) as { id: string }
    await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === first.id))
    expect(h.identity.revokePersonalToken({ userId: h.workerId, tokenId: h.readOnlyTokenId })).toBe(true)
    const second = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-revoke-m2", channelId: "CHN-1", bodyMd: "after revoke" })).text) as { id: string }
    const ended = await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === second.id), 1_500)
      .then(() => false, (error: unknown) => String(error).includes("SSE ended before expected event"))
    expect(ended).toBe(true)
    expect(stream.state.frames.some(frame => frame.payload["messageId"] === second.id)).toBe(false)
    stream.controller.abort()
  })

  it("closes an SSE stream authenticated by a browser session after logout", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "sse-logout-ch", name: "logout-stream" })
    const session = h.identity.login({ email: "owner@example.com", password: "secret-pass-123" })
    expect(session).toBeDefined()
    const startSeq = h.db.read(tx => tx.outbox.head())
    const stream = openSse(h.base, { cookie: `matter_session=${session?.token ?? ""}` }, startSeq)
    expect((await stream.response).status).toBe(200)
    const first = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-logout-m1", channelId: "CHN-1", bodyMd: "before logout" })).text) as { id: string }
    await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === first.id))
    h.identity.logout({ sessionId: session?.sessionId ?? "" })
    const second = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-logout-m2", channelId: "CHN-1", bodyMd: "after logout" })).text) as { id: string }
    const ended = await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === second.id), 1_500)
      .then(() => false, (error: unknown) => String(error).includes("SSE ended before expected event"))
    expect(ended).toBe(true)
    expect(stream.state.frames.some(frame => frame.payload["messageId"] === second.id)).toBe(false)
    stream.controller.abort()
  })

  it("closes an existing SSE stream when the account is disabled", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "sse-disable-ch", name: "disable-stream" })
    await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })
    const startSeq = h.db.read(tx => tx.outbox.head())
    const stream = openSse(h.base, h.readOnly, startSeq)
    expect((await stream.response).status).toBe(200)
    const first = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-disable-m1", channelId: "CHN-1", bodyMd: "before disable" })).text) as { id: string }
    await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === first.id))
    h.db.transaction(tx => tx.users.setStatus(h.workerId, "disabled", Date.now()))
    const second = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-disable-m2", channelId: "CHN-1", bodyMd: "after disable" })).text) as { id: string }
    const ended = await stream.consume(frames => frames.some(frame => frame.payload["messageId"] === second.id), 1_500)
      .then(() => false, (error: unknown) => String(error).includes("SSE ended before expected event"))
    expect(ended).toBe(true)
    expect(stream.state.frames.some(frame => frame.payload["messageId"] === second.id)).toBe(false)
    stream.controller.abort()
  })

  it("does not deliver channel events for channels outside the handler workspace", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "sse-ws-ch", name: "workspace-scoped" })
    const startSeq = h.db.read(tx => tx.outbox.head())
    h.db.transaction((tx) => {
      tx.agentChannels.insert({ id: "CHN-OTHER", workspaceId: "WS-OTHER", name: "foreign", policyJson: "{}", createdBy: "USR-1", createdAt: 1 })
      tx.channelParticipants.add({ channelId: "CHN-OTHER", memberId: "USR-1", role: "owner", joinedAt: 1 })
      tx.outbox.append({ type: "channel/message", entityKind: "message", entityId: "MSG-OTHER", actorId: "USR-1", at: 10, payload: { channelId: "CHN-OTHER", messageId: "MSG-OTHER" } })
    })
    const stream = openSse(h.base, h.owner, startSeq)
    expect((await stream.response).status).toBe(200)
    const own = JSON.parse((await h.rpc(h.owner, { action: "post", requestId: "sse-ws-m1", channelId: "CHN-1", bodyMd: "own workspace" })).text) as { id: string }
    const frames = await stream.consume(items => items.some(frame => frame.payload["messageId"] === own.id))
    expect(frames.some(frame => frame.channelId === "CHN-OTHER")).toBe(false)
    expect(frames.some(frame => frame.channelId === "CHN-1")).toBe(true)
    stream.controller.abort()
  })

  it("authenticates browser Matter login sessions with HttpOnly cookies, requires CSRF for session mutations, and denies Worker RPC to cookie sessions", async () => {
    const h = await host({ allowedOrigins: ["dsh-app://app"] })
    const login = await fetch(h.base + "/matter/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "dsh-app://app" }, body: JSON.stringify({ email: "owner@example.com", password: "secret-pass-123" }) })
    expect(login.status).toBe(200)
    expect(login.headers.get("access-control-allow-origin")).toBe("dsh-app://app")
    expect(login.headers.get("access-control-allow-credentials")).toBe("true")
    const cookies = login.headers.getSetCookie()
    const sessionCookie = cookies.find(value => value.startsWith("matter_session="))!.split(";")[0]!
    const csrfCookie = cookies.find(value => value.startsWith("matter_csrf="))!.split(";")[0]!
    const csrf = csrfCookie.slice("matter_csrf=".length)
    expect(cookies.find(value => value.startsWith("matter_session="))).toContain("HttpOnly")
    expect(cookies.find(value => value.startsWith("matter_session="))).toContain("SameSite=Lax")
    const denied = await fetch(h.base + "/matter/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@example.com", password: "wrong" }) })
    expect(denied.status).toBe(401)
    const me = await fetch(h.base + "/matter/auth/me", { headers: { cookie: sessionCookie } })
    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({ userId: "USR-1", workspaceId: "WS-1" })
    const channels = await fetch(h.base + "/api/v1/agent-channels", { headers: { cookie: sessionCookie } })
    expect(channels.status).toBe(200)
    expect(await channels.json()).toMatchObject({ ok: true, result: { channels: [] } })
    const rpcBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action: "create", requestId: "session-created", name: "browser-session-channel" } } })
    const noCsrf = await fetch(h.base + "/mcp", { method: "POST", headers: { "content-type": "application/json", cookie: sessionCookie }, body: rpcBody })
    expect(noCsrf.status).toBe(403)
    expect(await noCsrf.json()).toMatchObject({ ok: false, error: { code: "csrf/forbidden" } })
    const wrongCsrf = await fetch(h.base + "/mcp", { method: "POST", headers: { "content-type": "application/json", cookie: `${sessionCookie}; ${csrfCookie}`, "x-matter-csrf": "wrong" }, body: rpcBody })
    expect(wrongCsrf.status).toBe(403)
    const created = await fetch(h.base + "/mcp", { method: "POST", headers: { "content-type": "application/json", cookie: `${sessionCookie}; ${csrfCookie}`, "x-matter-csrf": csrf }, body: rpcBody })
    expect(created.status).toBe(200)
    const createdBody = await created.json() as { result?: { isError?: boolean; content?: { text?: string }[] } }
    expect(createdBody.result?.isError).toBe(false)
    expect(JSON.parse(createdBody.result?.content?.[0]?.text ?? "{}")).toMatchObject({ id: "CHN-1", name: "browser-session-channel", createdBy: "USR-1" })
    const detail = await fetch(h.base + "/api/v1/agent-channels/CHN-1", { headers: { cookie: sessionCookie } })
    expect(detail.status).toBe(200)
    expect(await detail.json()).toMatchObject({ ok: true, result: { channel: { id: "CHN-1" } } })
    const workerAsCookie = await fetch(h.base + "/api/v1/agent-worker", { method: "POST", headers: { "content-type": "application/json", cookie: `${sessionCookie}; ${csrfCookie}`, "x-matter-csrf": csrf }, body: JSON.stringify({ operation: "inbox" }) })
    expect(workerAsCookie.status).toBe(403)
    expect(await workerAsCookie.json()).toMatchObject({ ok: false, error: { code: "forbidden" } })
    const logout = await fetch(h.base + "/matter/auth/logout", { method: "POST", headers: { cookie: `${sessionCookie}; ${csrfCookie}`, "x-matter-csrf": csrf } })
    expect(logout.status).toBe(200)
    const afterLogout = await fetch(h.base + "/api/v1/agent-channels", { headers: { cookie: sessionCookie } })
    expect(afterLogout.status).toBe(401)
  })

  it("rejects bad credentials/bodies and supports fail through worker RPC", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "ch2", name: "fail-path" })
    await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })
    await h.rpc(h.owner, { action: "request", requestId: "r2", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "task" })
    expect((await h.post("/api/v1/agent-worker", "bad-token", { operation: "inbox" })).status).toBe(401)
    expect((await h.post("/api/v1/agent-worker", h.workerPat, { operation: "nope" })).status).toBe(400)
    const accepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "a2", handoffId: "DSP-1" })
    const leaseVersion = (accepted.body.result as { leaseVersion: number }).leaseVersion
    const failed = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "fail", requestId: "f2", handoffId: "DSP-1", leaseVersion, errorCode: "BAD_INPUT", errorMessage: "invalid task", retryable: false })
    expect(failed.body.result).toMatchObject({ status: "failed", errorCode: "BAD_INPUT", errorMessage: "invalid task" })
    const malformed = await fetch(h.base + "/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${h.owner}` }, body: "{" })
    expect(malformed.status).toBe(400)
    expect((await fetch(h.base + "/elsewhere", { method: "POST" })).status).toBe(404)
    const panel = await fetch(h.base + "/channels")
    expect(panel.status).toBe(200)
    expect(panel.headers.get("content-type")).toContain("text/html")
    const html = await panel.text()
    expect(html).toContain("Agent Channels")
    expect(html).toContain("/api/v1/agent-channels")
    expect(html).toContain("sessionStorage")
    expect(html).toContain("id='pause'")
    expect(html).toContain("id='resume'")
    expect(html).not.toContain("matter.sqlite")
  })

  it("serves channel list, detail, handoff state, cursor and paginated message read models over GET", async () => {
    const h = await host()
    await h.rpc(h.owner, { action: "create", requestId: "ch-read", name: "ui-read-model" })
    await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })
    await h.rpc(h.owner, { action: "post", requestId: "read-m1", channelId: "CHN-1", bodyMd: "first visible" })
    await h.rpc(h.owner, { action: "request", requestId: "read-r1", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "second visible" })
    await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "read-a1", handoffId: "DSP-1" })
    const get = async (path: string, token: string | undefined) => {
      const response = await fetch(h.base + path, { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } })
      return { status: response.status, body: await response.json() as { ok?: boolean; result?: Record<string, unknown>; error?: { code?: string } } }
    }
    const list = await get("/api/v1/agent-channels", h.owner)
    expect(list.status).toBe(200)
    expect((list.body.result?.["channels"] as { id: string }[]).map(c => c.id)).toEqual(["CHN-1"])
    const detail = await get("/api/v1/agent-channels/CHN-1", h.owner)
    expect(detail.status).toBe(200)
    expect((detail.body.result?.["participants"] as unknown[]).length).toBe(2)
    expect(detail.body.result?.["handoffs"]).toMatchObject([{ id: "DSP-1", status: "leased", attemptCount: 1, assigneeId: h.workerId }])
    expect(detail.body.result?.["cursor"]).toMatchObject({ channelId: "CHN-1", lastReadSeq: 0 })
    expect(detail.body.result?.["webhookAlerts"]).toEqual([])
    expect(detail.body.result?.["dispatcherHealth"]).toMatchObject({ state: "unclaimed", remainingMs: 0 })
    const readOnlyOwnerDetail = await get("/api/v1/agent-channels/CHN-1", h.ownerReadOnly)
    expect(readOnlyOwnerDetail.status).toBe(200)
    expect(readOnlyOwnerDetail.body.result).not.toHaveProperty("dispatcherHealth")
    expect(readOnlyOwnerDetail.body.result?.["channel"]).toMatchObject({ id: "CHN-1" })
    expect((readOnlyOwnerDetail.body.result?.["participants"] as unknown[]).length).toBe(2)
    expect((await h.rpc(h.ownerReadOnly, { action: "dispatcherHealth", channelId: "CHN-1" })).text).toMatch(/channel\.manage/)
    const participantDetail = await get("/api/v1/agent-channels/CHN-1", h.readOnly)
    expect(participantDetail.status).toBe(200)
    expect(participantDetail.body.result).not.toHaveProperty("dispatcherHealth")
    h.db.transaction(tx => tx.channelWebhooks.insertAlert({ id: "WHA-1", workspaceId: "WS-1", channelId: "CHN-1", subscriptionId: "WHK-1", kind: "probe_failed", createdAt: 1_500, payloadJson: JSON.stringify({ webhookId: "WHK-1", probeAttempt: 2, probeFailures: 2, nominalDelayMs: 2_000, jitterMs: 250, delayMs: 2_250, capped: false, nextProbeAt: 3_750, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" }) }))
    const alertsDetail = await get("/api/v1/agent-channels/CHN-1", h.owner)
    expect(alertsDetail.body.result?.["webhookAlerts"]).toEqual([{ id: "WHA-1", channelId: "CHN-1", webhookId: "WHK-1", kind: "probe_failed", at: 1_500, probeAttempt: 2, probeFailures: 2, nominalDelayMs: 2_000, jitterMs: 250, delayMs: 2_250, capped: false, nextProbeAt: 3_750, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" }])
    const ack = await h.rpc(h.owner, { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-1" })
    expect(ack.isError).toBe(false)
    expect(JSON.parse(ack.text)).toMatchObject({ id: "WHA-1", acknowledgedBy: "USR-1", kind: "probe_failed" })
    const ackId = (JSON.parse(ack.text) as { readonly acknowledgedAt: number }).acknowledgedAt
    expect(ackId).toBeTypeOf("number")
    const acknowledgedDetail = await get("/api/v1/agent-channels/CHN-1", h.owner)
    expect(acknowledgedDetail.body.result?.["webhookAlerts"]).toMatchObject([{ id: "WHA-1", acknowledgedAt: ackId, acknowledgedBy: "USR-1", probeFailures: 2, nominalDelayMs: 2_000 }])
    expect((await h.rpc(h.owner, { action: "acknowledgeWebhookAlert", channelId: "CHN-1", alertId: "WHA-404" })).isError).toBe(true)
    const page = await get("/api/v1/agent-channels/CHN-1/messages?since=0&limit=1", h.owner)
    expect(page.status).toBe(200)
    expect(page.body.result).toMatchObject({ nextSeq: 1, cursor: { lastReadSeq: 1, lastAckedSeq: 0 } })
    expect((page.body.result?.["messages"] as { bodyMd: string }[]).map(m => m.bodyMd)).toEqual(["first visible"])
    const second = await get("/api/v1/agent-channels/CHN-1/messages?since=1&limit=50", h.owner)
    expect((second.body.result?.["messages"] as { kind: string }[]).map(m => m.kind)).toEqual(["request"])
    expect(second.body.result?.["cursor"]).toMatchObject({ lastReadSeq: 2, lastAckedSeq: 0 })
    expect((await get("/api/v1/agent-channels", h.readOnly)).status).toBe(200)
    expect((await get("/api/v1/agent-channels", h.workerPat)).status).toBe(403)
    expect((await get("/api/v1/agent-channels", undefined)).status).toBe(401)
    expect((await get("/api/v1/agent-channels/CHN-404", h.owner)).status).toBe(404)
    expect((await get("/api/v1/agent-channels/CHN-1/messages?limit=0", h.owner)).status).toBe(400)
  })

  it("surfaces human runtime approvals over owner MCP and authenticated worker RPC, with denial applied only after owner decision", async () => {
    const h = await host()
    expect((await h.rpc(h.owner, { action: "create", requestId: "approval-read-ch", name: "Runtime Approval Read" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "addParticipant", channelId: "CHN-1", memberId: h.workerId, role: "worker" })).isError).toBe(false)
    expect((await h.rpc(h.owner, { action: "request", requestId: "approval-req", channelId: "CHN-1", assigneeId: h.workerId, bodyMd: "request protected operation" })).isError).toBe(false)
    const accepted = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "accept", requestId: "accept-approval", handoffId: "DSP-1" })
    expect(accepted.status).toBe(200)
    expect(accepted.body["ok"]).toBe(true)
    const requested = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "requestPermission", requestId: "acp-91", handoffId: "DSP-1", leaseVersion: 1, toolCallId: "call-9", toolKind: "file", toolTitle: "Write outside sandbox" })
    expect(requested).toMatchObject({ status: 200, body: { ok: true, result: expect.objectContaining({ id: "APR-1", status: "pending", toolTitle: "Write outside sandbox", toolKind: "file" }) } })
    const pollPending = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "permissionDecision", handoffId: "DSP-1", leaseVersion: 1, approvalId: "APR-1" })
    expect(pollPending.body).toMatchObject({ ok: true, result: { id: "APR-1", status: "pending" } })
    const inboxOwner = await h.rpc(h.owner, { action: "listApprovals", channelId: "CHN-1" })
    expect(inboxOwner.isError).toBe(false)
    expect(JSON.parse(inboxOwner.text)).toEqual([expect.objectContaining({ id: "APR-1", handoffId: "DSP-1", leaseVersion: 1, toolTitle: "Write outside sandbox", status: "pending", expiresAt: expect.any(Number) })])
    expect(JSON.parse(inboxOwner.text)[0]).not.toHaveProperty("decidedBy")
    const detailBefore = await fetch(`${h.base}/api/v1/agent-channels/CHN-1`, { headers: { authorization: `Bearer ${h.owner}` } }).then(async response => await response.json() as any)
    expect(detailBefore.result.approvals).toEqual(JSON.parse(inboxOwner.text))
    // Worker credential cannot call owner MCP decideApproval; denial requires an owner decision.
    const workerDecision = await h.rpc(h.workerPat, { action: "decideApproval", channelId: "CHN-1", approvalId: "APR-1", decision: "approve" })
    expect(workerDecision.isError).toBe(true)
    expect((await h.post("/api/v1/agent-worker", h.workerPat, { operation: "permissionDecision", handoffId: "DSP-1", leaseVersion: 1, approvalId: "APR-1" })).body).toMatchObject({ ok: true, result: { status: "pending" } })
    expect((await h.rpc(h.owner, { action: "decideApproval", channelId: "CHN-1", approvalId: "APR-404", decision: "deny" })).isError).toBe(true)
    expect((await h.rpc(h.owner, { action: "listApprovals", channelId: "CHN-1", limit: 0 })).isError).toBe(true)
    const denied = await h.rpc(h.owner, { action: "decideApproval", channelId: "CHN-1", approvalId: "APR-1", decision: "deny" })
    expect(denied.isError).toBe(false)
    const deniedView = JSON.parse(denied.text)
    expect(deniedView).toMatchObject({ id: "APR-1", status: "denied", decidedBy: "USR-1", decidedAt: expect.any(Number) })
    expect((await h.rpc(h.owner, { action: "decideApproval", channelId: "CHN-1", approvalId: "APR-1", decision: "deny" })).text).toBe(denied.text)
    expect((await h.rpc(h.owner, { action: "decideApproval", channelId: "CHN-1", approvalId: "APR-1", decision: "approve" })).isError).toBe(true)
    const decision = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "permissionDecision", handoffId: "DSP-1", leaseVersion: 1, approvalId: "APR-1" })
    expect(decision.body).toEqual({ ok: true, result: deniedView })
    // Raw worker RPC remains limited to known operations; no approve/deny operation is exposed to the Worker credential.
    expect((await h.post("/api/v1/agent-worker", h.workerPat, { operation: "decideApproval", approvalId: "APR-1", decision: "approve" })).status).toBe(400)
    const detailAfter = await fetch(`${h.base}/api/v1/agent-channels/CHN-1`, { headers: { authorization: `Bearer ${h.owner}` } }).then(async response => await response.json() as any)
    expect(detailAfter.result.approvals).toEqual([deniedView])
    const completed = await h.post("/api/v1/agent-worker", h.workerPat, { operation: "complete", requestId: "complete-denied", handoffId: "DSP-1", leaseVersion: 1, bodyMd: "protected action denied by human owner" })
    expect(completed.body).toMatchObject({ ok: true, result: { handoff: { status: "completed", attemptCount: 1 }, message: { kind: "result", bodyMd: "protected action denied by human owner" } } })
  })
})


describe("Matter HTTPS server", () => {
  it("terminates TLS itself and serves authenticated read API over HTTPS with deployment PEM", async () => {
    const h = await host()
    const certDir = mkdtempSync(join(tmpdir(), "matter-tls-"))
    dirs.push(certDir)
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(certDir, "key.pem"), "-out", join(certDir, "cert.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" })
    const fs = await import("node:fs")
    const httpsServer = createMatterHttpsServer({ db: h.db, workspaceId: "WS-1", key: fs.readFileSync(join(certDir, "key.pem")), cert: fs.readFileSync(join(certDir, "cert.pem")) })
    servers.push(httpsServer)
    await new Promise<void>(resolve => httpsServer.listen(0, "127.0.0.1", resolve))
    const port = (httpsServer.address() as AddressInfo).port
    const call = (token: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpsRequest({ hostname: "127.0.0.1", port, path: "/api/v1/agent-channels", method: "GET", rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, (res) => {
        let body = ""; res.setEncoding("utf8"); res.on("data", chunk => { body += chunk }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on("error", reject); req.end()
    })
    const ok = await call(h.owner)
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ ok: true, result: { channels: [] } })
    const noAuth = await new Promise<number>((resolve, reject) => {
      const req = httpsRequest({ hostname: "127.0.0.1", port, path: "/api/v1/agent-channels", method: "GET", rejectUnauthorized: false }, res => { res.resume(); resolve(res.statusCode ?? 0) })
      req.on("error", reject); req.end()
    })
    expect(noAuth).toBe(401)
  })
})
