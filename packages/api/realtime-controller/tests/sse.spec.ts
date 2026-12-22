import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { openMatterDb } from "@matter/storage-sqlite"
import { SSE_PATH, registerSseRoute, sseFrame, type SseWebServer } from "../src/sse.ts"
import type { EventFrameDto } from "../src/dto.ts"

const dirs: string[] = []
const servers: Server[] = []

/** One parsed SSE event block. */
interface SseEvent {
  readonly id: string
  readonly event: string
  readonly data: EventFrameDto
}

/**
 * Parse the SSE event blocks in one stream text, skipping comments.
 * @param text - accumulated response text.
 * @returns data-bearing blocks.
 */
function parseEvents(text: string): SseEvent[] {
  return text.split("\n\n").flatMap((block) => {
    const lines = block.split("\n").filter((line) => line !== "")
    const id = lines.find((line) => line.startsWith("id: "))?.slice(4)
    const eventName = lines.find((line) => line.startsWith("event: "))?.slice(7)
    const data = lines.find((line) => line.startsWith("data: "))?.slice(6)
    if (id === undefined || eventName === undefined || data === undefined) return []
    return [{ id, event: eventName, data: JSON.parse(data) as EventFrameDto }]
  })
}

/** Test host with a real HTTP server dispatching the registered SSE route. */
interface Host {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly base: string
  readonly pat: string
  readonly emit: (index: number) => void
  readonly fetchStream: (
    query: string,
    headers: Readonly<Record<string, string>>,
    wanted: (text: string) => boolean,
    timeoutMs?: number,
  ) => Promise<{ readonly response: Response; readonly text: string; readonly cancel: () => Promise<void> }>
  readonly close: () => Promise<void>
}

/**
 * Start one host with an owner PAT and the SSE route.
 * @returns host helpers.
 */
async function start(): Promise<Host> {
  const dir = mkdtempSync(join(tmpdir(), "matter-sse-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db, { now: () => 1_000 })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    password: "s3cret-pass",
  })
  const token = identity.createPersonalToken({ requestId: "p1", userId: "USR-1", name: "owner", scopes: [] })
  const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => void | Promise<void>>()
  const fake: SseWebServer = {
    register(route) {
      handlers.set(route.path, route.handler)
      return () => { handlers.delete(route.path) }
    },
  }
  registerSseRoute({
    db, identity, workspaceId: "WS-1", pollMs: 5, now: () => 1_000,
  }, fake)
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://x").pathname
    const handler = handlers.get(pathname)
    if (handler === undefined) {
      res.writeHead(404)
      res.end()
      return
    }
    void handler(req, res)
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve) })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  const base = `http://127.0.0.1:${String(address.port)}`
  return {
    db,
    identity,
    base,
    pat: token.token,
    emit: (index) => {
      db.transaction((tx) => {
        tx.outbox.append({
          type: "issue/changed",
          entityKind: "issue",
          entityId: `ISS-${String(index)}`,
          actorId: "USR-1",
          at: index,
        })
      })
    },
    fetchStream: async (query, headers, wanted, timeoutMs = 2_000) => {
      const controller = new AbortController()
      const response = await fetch(`${base}${SSE_PATH}${query}`, { headers, signal: controller.signal })
      if (response.status !== 200 || response.body === null) {
        controller.abort()
        return { response, text: "", cancel: async () => undefined }
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let text = ""
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      try {
        while (!wanted(text)) {
          const next = await reader.read()
          if (next.done) break
          text += decoder.decode(next.value, { stream: true })
        }
      } catch {
        // Abort or a closed connection ends the read; the accumulated text is asserted.
      } finally {
        clearTimeout(timer)
      }
      void timedOut
      return {
        response,
        text,
        cancel: async () => {
          await reader.cancel().catch(() => undefined)
          controller.abort()
        },
      }
    },
    close: async () => {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      db.close()
    },
  }
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("SSE event route", () => {
  it("rejects requests without credentials and non-GET methods", async () => {
    const host = await start()
    const anonymous = await fetch(`${host.base}${SSE_PATH}`)
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({ error: "unauthorized" })

    const wrongMethod = await fetch(`${host.base}${SSE_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.pat}` },
    })
    expect(wrongMethod.status).toBe(405)
    await host.close()
  })

  it("streams frames to a Bearer PAT and honours since", async () => {
    const host = await start()
    host.emit(1)
    host.emit(2)
    const headers = { authorization: `Bearer ${host.pat}` }

    const full = await host.fetchStream("", headers, (text) => parseEvents(text).length >= 2)
    expect(full.response.headers.get("content-type")).toContain("text/event-stream")
    const events = parseEvents(full.text)
    expect(events.map((entry) => entry.id)).toEqual(["1", "2"])
    expect(events[0]).toMatchObject({
      event: "issue/changed",
      data: { seq: 1, type: "issue/changed", entityKind: "issue", entityId: "ISS-1" },
    })
    await full.cancel()

    const resumed = await host.fetchStream("?since=1", headers, (text) => parseEvents(text).length >= 1)
    expect(parseEvents(resumed.text).map((entry) => entry.id)).toEqual(["2"])
    await resumed.cancel()
    await host.close()
  })

  it("accepts the browser session cookie", async () => {
    const host = await start()
    host.emit(1)
    const session = host.identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    expect(session).toBeDefined()
    const result = await host.fetchStream("", { cookie: `matter_session=${session?.token ?? ""}` }, (text) => parseEvents(text).length >= 1)
    expect(result.response.status).toBe(200)
    expect(parseEvents(result.text)[0]?.id).toBe("1")
    await result.cancel()
    await host.close()
  })

  it("rejects a token whose scope does not include resource.view", async () => {
    const host = await start()
    host.emit(1)
    const token = host.identity.createPersonalToken({
      requestId: "scoped-write", userId: "USR-1", name: "write-only", scopes: ["issue.write"],
    })
    const response = await fetch(`${host.base}${SSE_PATH}`, {
      headers: { authorization: `Bearer ${token.token}` },
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "forbidden" })
    await host.close()
  })

  it("emits a reset frame when the cursor fell below retention", async () => {
    const host = await start()
    host.emit(10)
    host.emit(20)
    host.emit(30)
    host.db.transaction((tx) => { tx.outbox.prune(25) })
    const result = await host.fetchStream("?since=1", { authorization: `Bearer ${host.pat}` }, (text) => parseEvents(text).length >= 2)
    const events = parseEvents(result.text)
    expect(events[0]).toMatchObject({ event: "reset", data: { seq: 0, reset: true, type: "reset" } })
    expect(events[1]?.data.seq).toBe(3)
    await result.cancel()
    await host.close()
  })

  it("stops delivering events after the token is revoked mid-stream", async () => {
    const host = await start()
    host.emit(1)
    const stream = await host.fetchStream("", { authorization: `Bearer ${host.pat}` }, (text) => parseEvents(text).length >= 1)
    expect(parseEvents(stream.text).map((entry) => entry.id)).toEqual(["1"])

    const tokenRow = host.db.read((tx) => tx.sessions.listTokens("USR-1")[0])
    if (tokenRow !== undefined) host.db.transaction((tx) => { tx.sessions.revokeToken(tokenRow.id, 2_000) })
    host.emit(2)
    await new Promise((resolve) => setTimeout(resolve, 80))
    await stream.cancel()
    expect(parseEvents(stream.text).map((entry) => entry.id)).toEqual(["1"])
    await host.close()
  })

  it("formats one frame as an SSE block", () => {
    expect(sseFrame({ seq: 7, type: "issue/changed", entityKind: "issue", entityId: "ISS-1", at: 10 })).toBe(
      `id: 7\nevent: issue/changed\ndata: {"seq":7,"type":"issue/changed","entityKind":"issue","entityId":"ISS-1","at":10}\n\n`,
    )
  })

  it("registers the route when a webserver is present in the host plugin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-sse-host-"))
    dirs.push(dir)
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    const ctx = new Context()
    ctx.provide("matterDb", db)
    const routes = new Map<string, { readonly auth?: string }>()
    ctx.provide("webServer", {
      register(route: { readonly path: string; readonly auth?: string }) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    } as never)
    const { apply } = await import("../src/host.ts")
    apply(ctx, { workspaceId: "WS-1", now: () => 1_000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(routes.get(SSE_PATH)?.auth).toBe("anonymous")
    await ctx.fiber.dispose()
    expect(routes.has(SSE_PATH)).toBe(false)
    db.close()
  })
})
