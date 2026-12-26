import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import {
  PROXY_PREFIX,
  apply as applyHost,
  createGatewayAdminProxy,
  normalizeGatewayUrl,
  registerGatewayProxy,
  resolveAdminRequest,
  type GatewayWebServerLike,
} from "../src/index.ts"

interface CapturedRequest {
  readonly method: string
  readonly url: string
  readonly headers: Headers
  readonly body: string
}

interface RunningServer {
  readonly server: Server
  readonly port: number
  readonly base: string
  close(): Promise<void>
}

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>): Promise<RunningServer> {
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => { resolve() })
  })
  const address = server.address()
  if (address === null || typeof address !== "object") throw new Error("test server did not bind")
  return {
    server,
    port: address.port,
    base: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolve, reject) => { server.close(error => error === undefined ? resolve() : reject(error)) }),
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}

const servers: RunningServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function startGatewayProxy(gatewayBase: string, options: { adminKey?: string; timeoutMs?: number } = {}): Promise<RunningServer> {
  const env: Record<string, string | undefined> = {}
  if (options.adminKey !== undefined) env.MATTER_GATEWAY_ADMIN_KEY = options.adminKey
  const handler = createGatewayAdminProxy({
    gatewayUrl: gatewayBase,
    env,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  })
  const proxy = await startServer((req, res) => { void handler(req, res) })
  servers.push(proxy)
  return proxy
}

async function startFakeGateway(respond: () => { status: number; body: unknown; delayMs?: number }): Promise<{ server: RunningServer; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = []
  const server = await startServer(async (req, res) => {
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      headers: new Headers(Object.entries(req.headers).flatMap(([key, value]): [string, string][] => value === undefined ? [] : [[key, Array.isArray(value) ? value.join(",") : value]])),
      body: await readBody(req),
    })
    const reply = respond()
    if (reply.delayMs !== undefined) await new Promise(resolve => setTimeout(resolve, reply.delayMs))
    res.writeHead(reply.status, { "content-type": "application/json; charset=utf-8" })
    res.end(JSON.stringify(reply.body))
  })
  servers.push(server)
  return { server, requests }
}

describe("resolveAdminRequest", () => {
  it("maps whitelisted admin paths and filters query parameters", () => {
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/overview`, "?days=7&origin=x")).toEqual({
      ok: true, method: "GET", route: { path: "/admin/overview", search: "days=7" },
    })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/usage`, "?days=30")).toEqual({
      ok: true, method: "GET", route: { path: "/admin/usage", search: "days=30" },
    })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/models`, "?provider=deepseek")).toEqual({
      ok: true, method: "GET", route: { path: "/admin/models", search: "provider=deepseek" },
    })
    expect(resolveAdminRequest("DELETE", `${PROXY_PREFIX}/keys/GK-abc`)).toEqual({
      ok: true, method: "DELETE", route: { path: "/admin/keys/GK-abc", search: "" },
    })
    expect(resolveAdminRequest("POST", `${PROXY_PREFIX}/catalog/refresh`)).toEqual({
      ok: true, method: "POST", route: { path: "/admin/catalog/refresh", search: "" },
    })
  })

  it("rejects non-whitelisted paths, bad methods, bad ids and bad days", () => {
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/../v1/models`)).toMatchObject({ ok: false, rejection: { status: 400 } })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/v1/models`)).toMatchObject({ ok: false, rejection: { status: 404 } })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/admin/overview`)).toMatchObject({ ok: false, rejection: { status: 404 } })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/keys/GK-1`)).toMatchObject({ ok: false, rejection: { status: 405 } })
    expect(resolveAdminRequest("DELETE", `${PROXY_PREFIX}/keys/bad%2Fid`)).toMatchObject({ ok: false, rejection: { status: 400 } })
    expect(resolveAdminRequest("POST", `${PROXY_PREFIX}/overview`)).toMatchObject({ ok: false, rejection: { status: 405 } })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}/usage`, "?days=abc")).toMatchObject({ ok: false, rejection: { status: 400 } })
    expect(resolveAdminRequest("GET", `${PROXY_PREFIX}`)).toMatchObject({ ok: false, rejection: { status: 404 } })
  })

  it("normalizes gateway origins and refuses non-loopback or credentialed URLs", () => {
    expect(normalizeGatewayUrl("http://127.0.0.1:4320/")).toBe("http://127.0.0.1:4320")
    expect(normalizeGatewayUrl("http://localhost:4320")).toBe("http://localhost:4320")
    expect(normalizeGatewayUrl("http://[::1]:4320")).toBe("http://[::1]:4320")
    expect(normalizeGatewayUrl("http://192.168.1.2:4320")).toBe("http://127.0.0.1:4320")
    expect(normalizeGatewayUrl("http://user:pass@127.0.0.1:4320")).toBe("http://127.0.0.1:4320")
    expect(normalizeGatewayUrl("javascript:alert(1)")).toBe("http://127.0.0.1:4320")
  })
})

describe("createGatewayAdminProxy", () => {
  it("forwards whitelisted requests, strips Origin, forwards body and adds the admin key", async () => {
    const gateway = await startFakeGateway(() => ({ status: 200, body: { ok: true, providers: [] } }))
    const proxy = await startGatewayProxy(gateway.server.base, { adminKey: "admin-secret" })

    const response = await fetch(`${proxy.base}/matter/gateway/overview?days=7&evil=1`, {
      headers: { origin: "http://127.0.0.1:50834", cookie: "matter_session=secret-cookie", authorization: "Bearer browser-token" },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, providers: [] })
    expect(response.headers.get("cache-control")).toBe("no-store")
    const captured = gateway.requests[0]
    expect(captured?.method).toBe("GET")
    expect(captured?.url).toBe("/admin/overview?days=7")
    expect(captured?.headers.get("authorization")).toBe("Bearer admin-secret")
    expect(captured?.headers.get("origin")).toBeNull()
    expect(captured?.headers.get("cookie")).toBeNull()

    const patch = await fetch(`${proxy.base}/matter/gateway/providers`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "deepseek", enabled: false }),
    })
    expect(patch.status).toBe(200)
    expect(gateway.requests[1]?.method).toBe("PATCH")
    expect(gateway.requests[1]?.url).toBe("/admin/providers")
    expect(gateway.requests[1]?.body).toBe(JSON.stringify({ provider: "deepseek", enabled: false }))
    expect(gateway.requests[1]?.headers.get("content-type")).toBe("application/json")

    const revoke = await fetch(`${proxy.base}/matter/gateway/keys/GK-abc`, { method: "DELETE" })
    expect(revoke.status).toBe(200)
    expect(gateway.requests[2]?.method).toBe("DELETE")
    expect(gateway.requests[2]?.url).toBe("/admin/keys/GK-abc")
  })

  it("omits Authorization when no admin key is configured", async () => {
    const gateway = await startFakeGateway(() => ({ status: 200, body: { ok: true } }))
    const proxy = await startGatewayProxy(gateway.server.base)
    const response = await fetch(`${proxy.base}/matter/gateway/balance`)
    expect(response.status).toBe(200)
    expect(gateway.requests[0]?.headers.get("authorization")).toBeNull()
  })

  it("rejects non-whitelisted paths and wrong methods without calling upstream", async () => {
    const gateway = await startFakeGateway(() => ({ status: 200, body: { ok: true } }))
    const proxy = await startGatewayProxy(gateway.server.base)

    const v1 = await fetch(`${proxy.base}/matter/gateway/v1/models`)
    expect(v1.status).toBe(404)
    expect(await v1.json()).toMatchObject({ error: { code: "not_found" } })

    const wrongMethod = await fetch(`${proxy.base}/matter/gateway/overview`, { method: "POST", body: "{}" })
    expect(wrongMethod.status).toBe(405)

    const tooLarge = await fetch(`${proxy.base}/matter/gateway/keys`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(300_000) }),
    })
    expect(tooLarge.status).toBe(413)
    expect(gateway.requests).toHaveLength(0)
  })

  it("relays gateway errors and redacts the admin key from response bodies", async () => {
    const gateway = await startFakeGateway(() => ({
      status: 401,
      body: { error: { message: "invalid key admin-secret", type: "authentication_error", code: "invalid_admin_key" } },
    }))
    const proxy = await startGatewayProxy(gateway.server.base, { adminKey: "admin-secret" })
    const response = await fetch(`${proxy.base}/matter/gateway/keys`)
    expect(response.status).toBe(401)
    const text = await response.text()
    expect(text).toContain("[redacted]")
    expect(text).not.toContain("admin-secret")
  })

  it("maps an unreachable gateway to 502 and a slow gateway to 504", async () => {
    const gateway = await startFakeGateway(() => ({ status: 200, body: { ok: true } }))
    const closed = await startServer(() => undefined)
    const closedBase = closed.base
    await closed.close()
    const unreachable = await startGatewayProxy(closedBase)
    const unreachableResponse = await fetch(`${unreachable.base}/matter/gateway/overview`)
    expect(unreachableResponse.status).toBe(502)
    expect(await unreachableResponse.json()).toMatchObject({ error: { code: "gateway_unreachable" } })

    const slow = await startFakeGateway(() => ({ status: 200, body: { ok: true }, delayMs: 400 }))
    const timeoutProxy = await startGatewayProxy(slow.server.base, { timeoutMs: 100 })
    const timeoutResponse = await fetch(`${timeoutProxy.base}/matter/gateway/overview`)
    expect(timeoutResponse.status).toBe(504)
    expect(await timeoutResponse.json()).toMatchObject({ error: { code: "gateway_timeout" } })
  })
})

describe("Host registration", () => {
  it("registers a required prefix route and returns the disposer", () => {
    const routes: unknown[] = []
    let disposed = false
    const webServer: GatewayWebServerLike = {
      register: (route) => {
        routes.push({ kind: route.kind, path: route.path, auth: route.auth, handler: typeof route.handler })
        return () => { disposed = true }
      },
    }
    const dispose = registerGatewayProxy(webServer, { gatewayUrl: "http://127.0.0.1:4320" })
    expect(routes).toEqual([{ kind: "prefix", path: "/matter/gateway", auth: "required", handler: "function" }])
    dispose()
    expect(disposed).toBe(true)
  })

  it("applies with a webserver present and degrades silently without one", () => {
    const routes: unknown[] = []
    const effects: string[] = []
    const webServer: GatewayWebServerLike = {
      register: (route) => {
        routes.push({ kind: route.kind, path: route.path, auth: route.auth })
        return () => undefined
      },
    }
    applyHost({
      inject: (_names, callback) => {
        callback({
          webServer,
          effect: (execute, label) => { effects.push(label ?? ""); execute() },
        })
      },
    }, { gatewayUrl: "http://127.0.0.1:4320" })
    expect(routes).toEqual([{ kind: "prefix", path: "/matter/gateway", auth: "required" }])
    expect(effects).toContain("ui-gateway: admin proxy route")

    expect(() => applyHost({ inject: (_names, callback) => { callback({ effect: () => undefined }) } })).not.toThrow()
    expect(() => applyHost({})).not.toThrow()
  })
})
