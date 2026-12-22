import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { openMatterDb } from "@matter/storage-sqlite"
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, createAuthRoutes, registerAuthRoutes } from "../src/routes.ts"
import type { WebServerLike } from "../src/routes.ts"
import type { AttemptLimit } from "../src/rate-limit.ts"

const dirs: string[] = []
const servers: Server[] = []

/** One cookie pair parsed from a Set-Cookie header. */
interface ParsedCookie {
  readonly name: string
  readonly value: string
  readonly header: string
}

/**
 * Parse one Set-Cookie header.
 * @param header - header value.
 * @returns name and decoded value.
 */
function parseCookie(header: string): ParsedCookie {
  const first = header.split(";")[0] ?? ""
  const eq = first.indexOf("=")
  return {
    name: first.slice(0, eq).trim(),
    value: decodeURIComponent(first.slice(eq + 1).trim()),
    header,
  }
}

/**
 * Start a real HTTP server dispatching to the registered auth routes.
 * @param options - secure cookie flag.
 * @returns base URL, cookie jar and close.
 */
async function start(options: {
  readonly secureCookie?: boolean
  readonly loginRateLimit?: AttemptLimit
  readonly inviteRateLimit?: AttemptLimit
} = {}): Promise<{
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly base: string
  readonly call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>
  readonly close: () => Promise<void>
}> {
  const dir = mkdtempSync(join(tmpdir(), "matter-auth-routes-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => 1_000 })
  const identity = createIdentityService(db, { now: () => 1_000 })
  const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => void | Promise<void>>()
  const fake: WebServerLike = {
    protocol: options.secureCookie === true ? "https:" : "http:",
    register(route) {
      handlers.set(route.path, route.handler)
      return () => { handlers.delete(route.path) }
    },
  }
  registerAuthRoutes({
    db,
    identity,
    workspaceId: "WS-1",
    secureCookie: options.secureCookie ?? false,
    ...(options.loginRateLimit === undefined ? {} : { loginRateLimit: options.loginRateLimit }),
    ...(options.inviteRateLimit === undefined ? {} : { inviteRateLimit: options.inviteRateLimit }),
    now: () => 1_000,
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
    call: (method, path, body, headers = {}) => fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    close: async () => {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      db.close()
    },
  }
}

/**
 * Pull the cookies a response sets into a Cookie header value and a CSRF token.
 * @param response - login/setup response.
 * @returns cookie pairs and token value.
 */
function cookiesOf(response: Response): { readonly pairs: readonly ParsedCookie[]; readonly header: string; readonly csrf: string } {
  const pairs = response.headers.getSetCookie().map(parseCookie)
  const csrf = pairs.find((pair) => pair.name === CSRF_COOKIE)?.value ?? ""
  const session = pairs.find((pair) => pair.name === SESSION_COOKIE)?.value ?? ""
  const header = pairs
    .filter((pair) => pair.value !== "")
    .map((pair) => `${pair.name}=${encodeURIComponent(pair.value)}`)
    .join("; ")
  void session
  return { pairs, header, csrf }
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("auth routes", () => {
  it("sets up the owner on an empty database and refuses a second setup", async () => {
    const app = await start()
    const first = await app.call("POST", "/matter/auth/setup", {
      email: "owner@example.com", name: "Owner", password: "s3cret-pass",
    })
    expect(first.status).toBe(201)
    const cookies = cookiesOf(first)
    expect(cookies.csrf).not.toBe("")
    const session = cookies.pairs.find((pair) => pair.name === SESSION_COOKIE)
    expect(session?.header).toContain("HttpOnly")
    expect(session?.header).toContain("SameSite=Lax")
    expect(session?.header).toContain("Path=/")
    expect(session?.header).not.toContain("Secure")

    const second = await app.call("POST", "/matter/auth/setup", {
      email: "other@example.com", name: "Other", password: "pw-123456",
    })
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ error: "already-initialized" })
    await app.close()
  })

  it("marks cookies Secure when the webserver is HTTPS", async () => {
    const app = await start({ secureCookie: true })
    const response = await app.call("POST", "/matter/auth/setup", {
      email: "owner@example.com", name: "Owner", password: "s3cret-pass",
    })
    const cookies = cookiesOf(response)
    for (const pair of cookies.pairs) expect(pair.header).toContain("Secure")
    await app.close()
  })

  it("logs in with the right password, rejects a wrong one, and serves /me", async () => {
    const app = await start()
    await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })

    const wrong = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "wrong" })
    expect(wrong.status).toBe(401)

    const login = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })
    expect(login.status).toBe(200)
    const cookies = cookiesOf(login)
    const me = await app.call("GET", "/matter/auth/me", undefined, { cookie: cookies.header })
    expect(me.status).toBe(200)
    expect(await me.json()).toEqual({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })

    const anonymous = await app.call("GET", "/matter/auth/me")
    expect(anonymous.status).toBe(401)
    await app.close()
  })

  it("requires the CSRF header for logout and revokes the session", async () => {
    const app = await start()
    await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })
    const login = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })
    const cookies = cookiesOf(login)

    const noCsrf = await app.call("POST", "/matter/auth/logout", undefined, { cookie: cookies.header })
    expect(noCsrf.status).toBe(403)
    expect((await app.call("GET", "/matter/auth/me", undefined, { cookie: cookies.header })).status).toBe(200)

    const logout = await app.call("POST", "/matter/auth/logout", undefined, {
      cookie: cookies.header,
      [CSRF_HEADER]: cookies.csrf,
    })
    expect(logout.status).toBe(200)
    const cleared = logout.headers.getSetCookie()
    expect(cleared.some((header) => header.startsWith(`${SESSION_COOKIE}=`) && header.includes("Max-Age=0"))).toBe(true)
    expect((await app.call("GET", "/matter/auth/me", undefined, { cookie: cookies.header })).status).toBe(401)
    await app.close()
  })

  it("creates an invite with CSRF, refuses without it, and accepts it with a session", async () => {
    const app = await start()
    await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })
    const login = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })
    const cookies = cookiesOf(login)

    const noCsrf = await app.call("POST", "/matter/auth/invites", { email: "bob@example.com" }, { cookie: cookies.header })
    expect(noCsrf.status).toBe(403)

    const created = await app.call("POST", "/matter/auth/invites", { email: "bob@example.com", role: "member" }, {
      cookie: cookies.header,
      [CSRF_HEADER]: cookies.csrf,
    })
    expect(created.status).toBe(201)
    const invite = await created.json() as { token: string }
    expect(typeof invite.token).toBe("string")

    const accepted = await app.call("POST", "/matter/auth/invites/accept", {
      token: invite.token, name: "Bob", password: "bobpw-123",
    })
    expect(accepted.status).toBe(200)
    const body = await accepted.json() as { userId: string; role: string; session: boolean }
    expect(body).toMatchObject({ userId: "USR-2", role: "member", session: true })
    const bobCookies = cookiesOf(accepted)
    const me = await app.call("GET", "/matter/auth/me", undefined, { cookie: bobCookies.header })
    expect(await me.json()).toEqual({ userId: "USR-2", workspaceId: "WS-1", role: "member" })

    const reused = await app.call("POST", "/matter/auth/invites/accept", {
      token: invite.token, name: "Bob", password: "bobpw-123",
    })
    expect(reused.status).toBe(409)
    await app.close()
  })

  it("limits repeated failed logins and invite attempts with 429 and Retry-After", async () => {
    const app = await start({ loginRateLimit: { max: 2, windowMs: 60_000 } })
    await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const wrong = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "wrong" })
      expect(wrong.status).toBe(401)
    }
    const blocked = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get("retry-after")).toBe("60")
    expect(await blocked.json()).toEqual({ error: "too-many-attempts" })
    await app.close()

    const inviteApp = await start({ inviteRateLimit: { max: 1, windowMs: 60_000 } })
    await inviteApp.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })
    const first = await inviteApp.call("POST", "/matter/auth/invites/accept", { token: "bad-token", name: "Bob" })
    expect(first.status).toBe(404)
    const second = await inviteApp.call("POST", "/matter/auth/invites/accept", { token: "bad-token", name: "Bob" })
    expect(second.status).toBe(429)
    expect(second.headers.get("retry-after")).toBe("60")
    await inviteApp.close()
  })

  it("validates the password policy at setup and changes the own password with CSRF", async () => {
    const app = await start()
    const shortSetup = await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "short" })
    expect(shortSetup.status).toBe(400)
    expect(await shortSetup.json()).toEqual({ error: "invalid-password" })
    await app.call("POST", "/matter/auth/setup", { email: "owner@example.com", name: "Owner", password: "s3cret-pass" })
    const token = app.identity.createPersonalToken({ requestId: "pat-1", userId: "USR-1", name: "cli", scopes: [] }).token
    const login = await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })
    const cookies = cookiesOf(login)

    const noCsrf = await app.call("POST", "/matter/auth/password", {
      currentPassword: "s3cret-pass", password: "new-pass-123",
    }, { cookie: cookies.header })
    expect(noCsrf.status).toBe(403)
    const wrongCurrent = await app.call("POST", "/matter/auth/password", {
      currentPassword: "wrong", password: "new-pass-123",
    }, { cookie: cookies.header, [CSRF_HEADER]: cookies.csrf })
    expect(wrongCurrent.status).toBe(403)
    const tooShort = await app.call("POST", "/matter/auth/password", {
      currentPassword: "s3cret-pass", password: "new",
    }, { cookie: cookies.header, [CSRF_HEADER]: cookies.csrf })
    expect(tooShort.status).toBe(400)
    expect(await tooShort.json()).toEqual({ error: "invalid-password" })

    const changed = await app.call("POST", "/matter/auth/password", {
      currentPassword: "s3cret-pass", password: "new-pass-123",
    }, { cookie: cookies.header, [CSRF_HEADER]: cookies.csrf })
    expect(changed.status).toBe(200)
    const changedBody = await changed.json() as { userId: string; revokedSessions: number; revokedTokens: number }
    expect(changedBody).toMatchObject({ userId: "USR-1", revokedTokens: 1 })
    expect(changedBody.revokedSessions).toBeGreaterThanOrEqual(1)
    expect(changed.headers.getSetCookie().some((header) => header.startsWith(`${SESSION_COOKIE}=`) && header.includes("Max-Age=0"))).toBe(true)
    expect((await app.call("GET", "/matter/auth/me", undefined, { cookie: cookies.header })).status).toBe(401)
    expect(app.identity.verifyPersonalToken({ token })).toBeUndefined()
    expect((await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "s3cret-pass" })).status).toBe(401)
    expect((await app.call("POST", "/matter/auth/login", { email: "owner@example.com", password: "new-pass-123" })).status).toBe(200)
    expect(app.db.read((tx) => tx.activity.list("member", "USR-1")).map((row) => row.event)).toContain("password/changed")
    await app.close()
  })

  it("rejects GET on a mutation route and malformed JSON", async () => {
    const app = await start()
    const wrongMethod = await app.call("GET", "/matter/auth/login")
    expect(wrongMethod.status).toBe(405)
    const bad = await fetch(`${app.base}/matter/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    })
    expect(bad.status).toBe(400)
    await app.close()
  })

  it("exposes the route table directly", () => {
    const db = openMatterDb({ file: ":memory:", workspaceId: "default" })
    const identity = createIdentityService(db)
    const routes = createAuthRoutes({ db, identity, workspaceId: "WS-1" })
    expect(routes.map((route) => `${route.method} ${route.path}`)).toEqual([
      "POST /matter/auth/setup",
      "POST /matter/auth/login",
      "POST /matter/auth/password",
      "POST /matter/auth/logout",
      "GET /matter/auth/me",
      "POST /matter/auth/invites",
      "POST /matter/auth/invites/accept",
    ])
    db.close()
  })
})
