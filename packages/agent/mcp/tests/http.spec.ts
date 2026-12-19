import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer, type Server } from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { createMcpHttpHandler, type McpHttpHandler } from "../src/index.ts"

const dirs: string[] = []
const servers: Server[] = []
const dbs: MatterDb[] = []

async function host(): Promise<{ readonly url: string; readonly owner: string; readonly viewer: string; readonly db: MatterDb }> {
  const dir = mkdtempSync(join(tmpdir(), "matter-mcp-http-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  dbs.push(db)
  const identity = createIdentityService(db, { now: () => 1_000 })
  identity.createOwner({ requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W" })
  const owner = identity.createPersonalToken({ requestId: "p1", userId: "USR-1", name: "owner", scopes: [] })
  const member = identity.addMember({ requestId: "m1", workspaceId: "WS-1", email: "v@example.com", name: "Viewer", role: "viewer" })
  const viewer = identity.createPersonalToken({ requestId: "p2", userId: member.userId, name: "viewer", scopes: [] })
  const handler: McpHttpHandler = createMcpHttpHandler({ db, workspaceId: "WS-1", now: () => 1_000 })
  const server = createServer((req, res) => { void handler(req, res) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return { url: `http://127.0.0.1:${String(address.port)}/mcp`, owner: owner.token, viewer: viewer.token, db }
}

async function post(url: string, token: string | undefined, body: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: text === "" ? undefined : JSON.parse(text) as unknown }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()))
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("MCP HTTP transport", () => {
  it("requires a valid bearer token for initialize and lists tools when authorized", async () => {
    const { url, owner } = await host()
    const unauthorized = await post(url, undefined, { jsonrpc: "2.0", id: 1, method: "initialize" })
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.body.error.code).toBe(-32001)
    const init = await post(url, owner, { jsonrpc: "2.0", id: 1, method: "initialize" })
    expect(init.status).toBe(200)
    expect(init.body.result.serverInfo.name).toBe("matter-mcp")
    const listed = await post(url, owner, { jsonrpc: "2.0", id: 2, method: "tools/list" })
    expect(listed.body.result.tools).toHaveLength(6)
  })

  it("authorizes tool calls per token and returns tool errors for viewer writes", async () => {
    const { url, owner, viewer } = await host()
    const created = await post(url, owner, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_issue", arguments: { action: "create", requestId: "i1", title: "By owner", issueType: "task" } } })
    expect(created.body.result.isError).toBe(false)
    const listed = await post(url, viewer, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "matter_issue", arguments: { action: "list" } } })
    expect(listed.body.result.isError).toBe(false)
    expect(JSON.parse(listed.body.result.content[0].text)).toHaveLength(1)
    const denied = await post(url, viewer, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "matter_issue", arguments: { action: "create", requestId: "i2", title: "No", issueType: "task" } } })
    expect(denied.body.result.isError).toBe(true)
    expect(denied.body.result.content[0].text).toContain("forbidden")
  })

  it("answers parse errors, invalid requests and notifications", async () => {
    const { url, owner } = await host()
    const parse = await post(url, owner, "{bad")
    expect(parse.status).toBe(400)
    expect(parse.body.error.code).toBe(-32700)
    const batch = await post(url, owner, [{ jsonrpc: "2.0", id: 1, method: "initialize" }])
    expect(batch.status).toBe(400)
    expect(batch.body.error.code).toBe(-32600)
    const notification = await post(url, owner, { jsonrpc: "2.0", method: "notifications/initialized" })
    expect(notification.status).toBe(202)
    expect(notification.body).toBeUndefined()
    const getResponse = await fetch(url)
    expect(getResponse.status).toBe(405)
  })
})
