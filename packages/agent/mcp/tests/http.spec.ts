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

async function host() {
  const dir = mkdtempSync(join(tmpdir(), "matter-http-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db)
  identity.createOwner({ requestId: "owner", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "secret" })
  const owner = identity.createPersonalToken({ requestId: "ot", userId: "USR-1", name: "owner-model", scopes: ["channel.read", "channel.post", "channel.manage"] })
  const worker = identity.addMember({ requestId: "wm", workspaceId: "WS-1", email: "agent@example.com", name: "Agent", role: "member", kind: "agent" })
  const workerPat = identity.createPersonalToken({ requestId: "wt", userId: worker.userId, name: "worker-host", scopes: ["channel.work"] })
  const readOnly = identity.createPersonalToken({ requestId: "rt", userId: worker.userId, name: "observe", scopes: ["channel.read"] })
  const server = createMatterHttpServer({ db, workspaceId: "WS-1" })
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
  return { db, base, post, rpc, owner: owner.token, workerPat: workerPat.token, readOnly: readOnly.token, workerId: worker.userId }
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
