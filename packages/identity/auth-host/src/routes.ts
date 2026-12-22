/**
 * Browser sign-in routes for Matter: setup, login, logout, `/me`, invites.
 *
 * A route handler owns its own response. The routes are registered with
 * `auth: "anonymous"` on the DSH webserver because Matter verifies its own cookie
 * — the DSH webserver's admission sits in front of every route, and a signed-in
 * Matter member has not necessarily signed in to DSH's own web UI.
 *
 * ## Cookies and CSRF
 *
 * - `matter_session` — the opaque session token, `HttpOnly`, `SameSite=Lax`,
 *   `Path=/`, `Secure` on HTTPS. The token is the same one `identity.login`
 *   stores a hash of; nothing else is trusted.
 * - `matter_csrf` — a readable double-submit token, `SameSite=Lax`. Mutations
 *   authenticated by the session cookie (logout, creating invites) require the
 *   `x-matter-csrf` header to match it in constant time.
 *
 * The pre-session routes (`setup`, `login`, `invites/accept`) have no session to
 * ride on; `SameSite=Lax` plus JSON content type covers them.
 *
 * @module @matter/auth-host/routes
 */

import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { decideRequest } from "@matter/authorize"
import type { IdentityService } from "@matter/identity"
import { StorageError, type MatterDb } from "@matter/storage"
import { MEMBER_ROLES, type MemberRole } from "@matter/vocab"
import { OIDC_TRANSACTION_COOKIE, OIDC_TRANSACTION_TTL_SECONDS, OidcClient, OidcError, type OidcConfig } from "./oidc.ts"
export { OidcClient, type OidcConfig }
import { AttemptLimiter, DEFAULT_INVITE_LIMIT, DEFAULT_LOGIN_LIMIT, type AttemptLimit } from "./rate-limit.ts"

/** Cookie carrying the session token. */
export const SESSION_COOKIE = "matter_session"

/** Cookie carrying the double-submit CSRF token. */
export const CSRF_COOKIE = "matter_csrf"

/** Header a mutation must carry with the CSRF token. */
export const CSRF_HEADER = "x-matter-csrf"

/** Default session lifetime, in seconds: 30 days. */
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

/** Largest JSON body accepted, in bytes. */
const MAX_BODY_BYTES = 64 * 1024

/** Structural slice of the DSH webserver this module registers on. */
export interface WebServerLike {
  readonly protocol?: string
  register(route: {
    readonly kind: "exact" | "prefix"
    readonly path: string
    readonly auth?: "anonymous" | "required" | "deny"
    readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Dependencies for building the auth routes. */
export interface AuthRouteDeps {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly workspaceId: string
  /** Whether cookies get the `Secure` attribute; pass the webserver's protocol. */
  readonly secureCookie?: boolean
  /** Failed login budget per client address; defaults to {@link DEFAULT_LOGIN_LIMIT}. */
  readonly loginRateLimit?: AttemptLimit
  /** Failed invitation-accept budget per client address; defaults to {@link DEFAULT_INVITE_LIMIT}. */
  readonly inviteRateLimit?: AttemptLimit
  /** Clock override. */
  readonly now?: () => number
  /** Configured OIDC relying party; when absent no SSO routes are registered. */
  readonly oidc?: OidcClient
}

/** One handler row. */
export interface AuthRoute {
  readonly method: "GET" | "POST"
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}

/** Send one JSON response. */
function sendJson(res: ServerResponse, status: number, body: unknown, cookies: readonly string[] = []): void {
  const headers: Record<string, string | string[]> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  }
  if (cookies.length > 0) headers["set-cookie"] = [...cookies]
  res.writeHead(status, headers)
  res.end(JSON.stringify(body))
}

/** Redirect without a response body, carrying zero or more cookies. */
function sendRedirect(res: ServerResponse, status: 302 | 303, location: string, cookies: readonly string[]): void {
  const headers: Record<string, string | string[]> = { location, "cache-control": "no-store", "referrer-policy": "no-referrer" }
  if (cookies.length > 0) headers["set-cookie"] = [...cookies]
  res.writeHead(status, headers)
  res.end()
}

/**
 * Read a bounded JSON body.
 * @param req - incoming request.
 * @returns parsed object, or `undefined` when absent or invalid.
 */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer
    size += buffer.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Read one cookie off the request headers.
 * @param req - incoming request.
 * @param name - cookie name.
 * @returns the value, or `undefined`.
 */
export function cookieOf(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie
  if (header === undefined) return undefined
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return undefined
}

/**
 * Read one cookie off a Fetch/record header bag (connection auth shape).
 * @param headers - headers.
 * @param name - cookie name.
 * @returns the value, or `undefined`.
 */
export function cookieOfHeaders(
  headers: Readonly<Record<string, string | readonly string[] | undefined>> | Headers,
  name: string,
): string | undefined {
  let header: string | undefined
  const maybeGet = headers as { get?: (key: string) => string | null }
  if (typeof maybeGet.get === "function") {
    const value = maybeGet.get("cookie")
    header = value === null ? undefined : value
  } else {
    const record = headers as Readonly<Record<string, string | readonly string[] | undefined>>
    const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === "cookie")
    const value = key === undefined ? undefined : record[key]
    header = typeof value === "string" ? value : value?.[0]
  }
  if (header === undefined) return undefined
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return undefined
}

/**
 * Build one `Set-Cookie` value.
 * @param name - cookie name.
 * @param value - cookie value.
 * @param options - attributes.
 * @returns header value.
 */
function cookieString(name: string, value: string, options: {
  readonly maxAge?: number
  readonly httpOnly?: boolean
  readonly secure?: boolean
}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax"]
  if (options.httpOnly === true) parts.push("HttpOnly")
  if (options.secure === true) parts.push("Secure")
  if (options.maxAge !== undefined) parts.push(`Max-Age=${String(options.maxAge)}`)
  return parts.join("; ")
}

/**
 * Compare two tokens in constant time.
 * @param left - first.
 * @param right - second.
 * @returns whether they match.
 */
function sameToken(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Build the session and CSRF cookies for one login.
 * @param token - session token.
 * @param csrf - CSRF token.
 * @param secure - whether to add `Secure`.
 * @returns two header values.
 */
function sessionCookies(token: string, csrf: string, secure: boolean): readonly string[] {
  return [
    cookieString(SESSION_COOKIE, token, { maxAge: SESSION_MAX_AGE_SECONDS, httpOnly: true, secure }),
    cookieString(CSRF_COOKIE, csrf, { maxAge: SESSION_MAX_AGE_SECONDS, secure }),
  ]
}

/** Cookies clearing both tokens. */
function clearedCookies(secure: boolean): readonly string[] {
  return [
    cookieString(SESSION_COOKIE, "", { maxAge: 0, httpOnly: true, secure }),
    cookieString(CSRF_COOKIE, "", { maxAge: 0, secure }),
  ]
}

/** Short-lived encrypted OIDC transaction cookie; HttpOnly, SameSite=Lax, never readable by script. */
function oidcTransactionCookie(value: string, secure: boolean, maxAgeSeconds: number): string {
  return cookieString(OIDC_TRANSACTION_COOKIE, value, { maxAge: maxAgeSeconds, httpOnly: true, secure })
}

/**
 * The auth route table.
 * @param deps - database, identity service, workspace and cookie flags.
 * @returns routes to register on the webserver.
 */
export function createAuthRoutes(deps: AuthRouteDeps): readonly AuthRoute[] {
  const { db, identity, workspaceId } = deps
  const secure = deps.secureCookie === true
  const now = deps.now ?? Date.now
  const loginLimiter = new AttemptLimiter(deps.loginRateLimit ?? DEFAULT_LOGIN_LIMIT, now)
  const inviteLimiter = new AttemptLimiter(deps.inviteRateLimit ?? DEFAULT_INVITE_LIMIT, now)

  /** Bucket key for one request's client address. */
  const clientKey = (req: IncomingMessage): string => req.socket.remoteAddress ?? "unknown"

  /** Refuse with a retry hint when a limiter bucket is exhausted. */
  const tooMany = (res: ServerResponse, waitMs: number): void => {
    res.setHeader("retry-after", String(Math.max(1, Math.ceil(waitMs / 1000))))
    sendJson(res, 429, { error: "too-many-attempts" })
  }

  /** Resolve the caller from the session cookie, if any. */
  const sessionOf = (req: IncomingMessage): { readonly userId: string; readonly sessionId: string; readonly role: MemberRole } | undefined => {
    const token = cookieOf(req, SESSION_COOKIE)
    if (token === undefined) return undefined
    const session = identity.verifySession({ token })
    if (session === undefined) return undefined
    const principal = identity.resolvePrincipal({ workspaceId, userId: session.userId })
    if (principal === undefined) return undefined
    return { userId: session.userId, sessionId: session.sessionId, role: principal.role }
  }

  /** Verify the double-submit CSRF token on an authenticated mutation. */
  const csrfOk = (req: IncomingMessage): boolean => {
    const cookie = cookieOf(req, CSRF_COOKIE)
    const header = req.headers[CSRF_HEADER]
    const value = typeof header === "string" ? header : header?.[0]
    if (cookie === undefined || value === undefined) return false
    return sameToken(cookie, value)
  }

  /** A missing session or CSRF token refusal. */
  const refuse = (res: ServerResponse, status: number, error: string): void => {
    sendJson(res, status, { error })
  }

  const requirePost = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.method === "POST") return true
    sendJson(res, 405, { error: "method-not-allowed" })
    return false
  }

  const requireSession = (
    req: IncomingMessage,
    res: ServerResponse,
  ): { readonly userId: string; readonly sessionId: string; readonly role: MemberRole } | undefined => {
    const session = sessionOf(req)
    if (session === undefined) {
      refuse(res, 401, "unauthorized")
      return undefined
    }
    return session
  }

  /** OIDC failures are generic to callers and always clear the one-time transaction cookie. */
  const oidcRefuse = (res: ServerResponse, status: number, error: string): void => {
    sendJson(res, status, { error }, [oidcTransactionCookie("", secure, 0)])
  }

  const oidcRoutes: AuthRoute[] = deps.oidc === undefined ? [] : [
    {
      method: "GET",
      path: "/matter/auth/oidc/status",
      async handler(_req, res) {
        const oidc = deps.oidc as OidcClient
        sendJson(res, 200, { enabled: true, provider: oidc.providerKey, displayName: oidc.config.displayName })
      },
    },
    {
      method: "GET",
      path: "/matter/auth/oidc/login",
      async handler(req, res) {
        const oidc = deps.oidc as OidcClient
        try {
          const url = new URL(req.url ?? "/", "http://matter.invalid")
          const returnTo = url.searchParams.get("returnTo") ?? undefined
          const started = await oidc.begin({ intent: "login", ...(returnTo === null || returnTo === undefined ? {} : { returnTo }) })
          sendRedirect(res, 302, started.authorizationUrl, [oidcTransactionCookie(started.cookieValue, secure, OIDC_TRANSACTION_TTL_SECONDS)])
        } catch (error) {
          if (error instanceof OidcError) return oidcRefuse(res, 502, "oidc-provider-unavailable")
          return oidcRefuse(res, 400, "oidc-invalid-request")
        }
      },
    },
    {
      method: "POST",
      path: "/matter/auth/oidc/link/start",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const session = requireSession(req, res)
        if (session === undefined) return
        if (!csrfOk(req)) return refuse(res, 403, "csrf")
        const oidc = deps.oidc as OidcClient
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const returnTo = typeof body["returnTo"] === "string" ? body["returnTo"] : undefined
        try {
          const started = await oidc.begin({ intent: "link", userId: session.userId, sessionId: session.sessionId, ...(returnTo === undefined ? {} : { returnTo }) })
          sendJson(res, 200, { authorizationUrl: started.authorizationUrl, expiresAt: started.expiresAt }, [oidcTransactionCookie(started.cookieValue, secure, OIDC_TRANSACTION_TTL_SECONDS)])
        } catch (error) {
          if (error instanceof OidcError) return refuse(res, 502, "oidc-provider-unavailable")
          return refuse(res, 400, "oidc-invalid-request")
        }
      },
    },
    {
      method: "GET",
      path: "/matter/auth/oidc/callback",
      async handler(req, res) {
        const oidc = deps.oidc as OidcClient
        const url = new URL(req.url ?? "/", "http://matter.invalid")
        const state = url.searchParams.get("state") ?? ""
        const code = url.searchParams.get("code") ?? ""
        const providerError = url.searchParams.get("error")
        const txCookie = cookieOf(req, OIDC_TRANSACTION_COOKIE)
        const decoded = oidc.codec.decode(txCookie)
        if (decoded === undefined) return oidcRefuse(res, 400, "oidc-invalid-state")
        const transaction = oidc.validateTransaction(txCookie, state, decoded.intent, deps.now === undefined ? Date.now() : deps.now())
        if (transaction === undefined) return oidcRefuse(res, 400, "oidc-invalid-state")
        if (providerError !== null) return oidcRefuse(res, 403, "oidc-authorization-denied")
        if (code === "") return oidcRefuse(res, 400, "oidc-missing-code")
        let verified
        try {
          verified = await oidc.completeAuthorizationCode({ transaction, code })
        } catch (error) {
          if (error instanceof OidcError) {
            const unavailable = error.code === "oidc-discovery-failed" || error.code === "oidc-jwks-failed" || error.code === "oidc-token-exchange-failed"
            return oidcRefuse(res, unavailable ? 502 : 401, unavailable ? "oidc-provider-unavailable" : "oidc-authentication-failed")
          }
          return oidcRefuse(res, 401, "oidc-authentication-failed")
        }
        if (transaction.intent === "login") {
          // Unknown identities never auto-provision or link by email; only an existing verified binding on an active workspace member may open a session.
          const session = identity.loginWithExternalIdentity({ workspaceId, provider: oidc.providerKey, externalId: verified.subject })
          if (session === undefined) return oidcRefuse(res, 403, "oidc-identity-not-linked")
          const csrf = randomBytes(24).toString("hex")
          sendRedirect(res, 303, transaction.returnTo, [...sessionCookies(session.token, csrf, secure), oidcTransactionCookie("", secure, 0)])
          return
        }
        const session = sessionOf(req)
        if (session === undefined) return oidcRefuse(res, 401, "oidc-link-session-required")
        if (transaction.userId !== session.userId || transaction.sessionId !== session.sessionId) return oidcRefuse(res, 403, "oidc-link-session-mismatch")
        try {
          identity.linkExternalIdentity({
            userId: session.userId, workspaceId, provider: oidc.providerKey, externalId: verified.subject,
            ...(verified.login === undefined ? {} : { login: verified.login }),
          })
        } catch (error) {
          if (error instanceof StorageError) {
            if (error.code === "storage/conflict") return oidcRefuse(res, 409, "oidc-identity-already-linked")
            if (error.code === "storage/not-found" || error.code === "storage/invalid-request") return oidcRefuse(res, 403, "oidc-link-not-allowed")
          }
          return oidcRefuse(res, 500, "oidc-link-failed")
        }
        sendRedirect(res, 303, transaction.returnTo, [oidcTransactionCookie("", secure, 0)])
      },
    },
    {
      method: "GET",
      path: "/matter/auth/oidc/identities",
      async handler(req, res) {
        const session = requireSession(req, res)
        if (session === undefined) return
        const oidc = deps.oidc as OidcClient
        const identities = identity.listExternalIdentities(session.userId)
          .filter(record => record.provider === oidc.providerKey && record.verifiedAt !== undefined)
          .map(record => ({
            provider: record.provider, externalId: record.externalId, ...(record.login === undefined ? {} : { login: record.login }), verifiedAt: record.verifiedAt as number,
          }))
        sendJson(res, 200, { provider: oidc.providerKey, displayName: oidc.config.displayName, identities })
      },
    },
    {
      method: "POST",
      path: "/matter/auth/oidc/identities/unlink",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const session = requireSession(req, res)
        if (session === undefined) return
        if (!csrfOk(req)) return refuse(res, 403, "csrf")
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const externalId = typeof body["externalId"] === "string" ? body["externalId"].trim() : ""
        if (externalId === "" || externalId.length > 255 || /[\u0000-\u001f]/.test(externalId)) return refuse(res, 400, "oidc-invalid-subject")
        if (body["provider"] !== undefined && body["provider"] !== (deps.oidc as OidcClient).providerKey) return refuse(res, 400, "oidc-invalid-provider")
        const oidc = deps.oidc as OidcClient
        try {
          const removed = identity.unlinkExternalIdentity({ userId: session.userId, provider: oidc.providerKey, externalId })
          if (!removed) return refuse(res, 404, "oidc-identity-not-found")
        } catch (error) {
          if (error instanceof StorageError && error.code === "storage/conflict") return refuse(res, 409, "oidc-last-sign-in-method")
          return refuse(res, 500, "oidc-unlink-failed")
        }
        sendJson(res, 200, { ok: true, removed: true, provider: oidc.providerKey })
      },
    },
  ]

  return [
    {
      method: "POST",
      path: "/matter/auth/setup",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const email = typeof body["email"] === "string" ? body["email"].trim() : ""
        const name = typeof body["name"] === "string" ? body["name"].trim() : ""
        const password = typeof body["password"] === "string" ? body["password"] : ""
        if (email === "" || name === "" || password === "") return refuse(res, 400, "missing-fields")
        const workspaceName = typeof body["workspaceName"] === "string" && body["workspaceName"].trim() !== ""
          ? body["workspaceName"].trim()
          : "Matter"
        const workspaceSlug = typeof body["workspaceSlug"] === "string" && body["workspaceSlug"].trim() !== ""
          ? body["workspaceSlug"].trim()
          : workspaceId
        try {
          const owner = db.transaction((tx) => {
            if (tx.users.count() > 0) return undefined
            return identity.createOwner({
              requestId: randomUUID(),
              email,
              name,
              password,
              workspaceName,
              workspaceSlug,
            })
          })
          if (owner === undefined) return refuse(res, 409, "already-initialized")
          const session = identity.login({ email, password })
          if (session === undefined) return refuse(res, 500, "session-failed")
          const csrf = randomBytes(24).toString("hex")
          sendJson(res, 201, { userId: owner.id, workspaceId }, sessionCookies(session.token, csrf, secure))
        } catch (error) {
          if (error instanceof StorageError && error.code === "storage/conflict") return refuse(res, 409, "already-exists")
          if (error instanceof StorageError && error.code === "storage/invalid-request") return refuse(res, 400, "invalid-password")
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/matter/auth/login",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const key = clientKey(req)
        const wait = loginLimiter.blocked(key)
        if (wait > 0) return tooMany(res, wait)
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const email = typeof body["email"] === "string" ? body["email"].trim() : ""
        const password = typeof body["password"] === "string" ? body["password"] : ""
        if (email === "" || password === "") return refuse(res, 400, "missing-fields")
        const session = identity.login({ email, password })
        if (session === undefined) {
          loginLimiter.fail(key)
          return refuse(res, 401, "invalid-credentials")
        }
        loginLimiter.clear(key)
        const csrf = randomBytes(24).toString("hex")
        sendJson(res, 200, { ok: true }, sessionCookies(session.token, csrf, secure))
      },
    },
    {
      method: "POST",
      path: "/matter/auth/password",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const session = requireSession(req, res)
        if (session === undefined) return
        if (!csrfOk(req)) return refuse(res, 403, "csrf")
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const currentPassword = typeof body["currentPassword"] === "string" ? body["currentPassword"] : ""
        const password = typeof body["password"] === "string" ? body["password"] : ""
        if (currentPassword === "" || password === "") return refuse(res, 400, "missing-fields")
        const email = db.read((tx) => tx.users.get(session.userId)?.email)
        if (email === undefined) return refuse(res, 401, "unauthorized")
        const verified = identity.authenticate({ email, password: currentPassword })
        if (verified === undefined || verified.id !== session.userId) return refuse(res, 403, "invalid-credentials")
        try {
          const result = identity.setPassword({ userId: session.userId, password })
          const at = now()
          db.transaction((tx) => {
            tx.activity.append({
              entityKind: "member",
              entityId: session.userId,
              event: "password/changed",
              actorId: session.userId,
              at,
              payload: { via: "browser" },
              uid: `password/changed:${session.userId}:${String(at)}:${randomUUID()}`,
            })
          })
          sendJson(res, 200, result, clearedCookies(secure))
        } catch (error) {
          if (error instanceof StorageError && error.code === "storage/invalid-request") {
            return refuse(res, 400, "invalid-password")
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/matter/auth/logout",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const session = requireSession(req, res)
        if (session === undefined) return
        if (!csrfOk(req)) return refuse(res, 403, "csrf")
        identity.logout({ sessionId: session.sessionId })
        sendJson(res, 200, { ok: true }, clearedCookies(secure))
      },
    },
    {
      method: "GET",
      path: "/matter/auth/me",
      async handler(req, res) {
        const session = sessionOf(req)
        if (session === undefined) return refuse(res, 401, "unauthorized")
        sendJson(res, 200, { userId: session.userId, workspaceId, role: session.role })
      },
    },
    {
      method: "POST",
      path: "/matter/auth/invites",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const session = requireSession(req, res)
        if (session === undefined) return
        if (!csrfOk(req)) return refuse(res, 403, "csrf")
        if (!decideRequest({ role: session.role, action: "member.invite" }).allowed) return refuse(res, 403, "forbidden")
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const email = typeof body["email"] === "string" ? body["email"].trim() : ""
        const role = typeof body["role"] === "string" ? body["role"] : "member"
        if (email === "") return refuse(res, 400, "missing-fields")
        if (!(MEMBER_ROLES as readonly string[]).includes(role)) return refuse(res, 400, "invalid-role")
        const ttlMs = typeof body["ttlMs"] === "number" ? body["ttlMs"] : undefined
        const invite = identity.createInvite({
          requestId: typeof body["requestId"] === "string" ? body["requestId"] : randomUUID(),
          workspaceId,
          email,
          role: role as MemberRole,
          createdBy: session.userId,
          ...(ttlMs === undefined ? {} : { ttlMs }),
        })
        sendJson(res, 201, invite)
      },
    },
    {
      method: "POST",
      path: "/matter/auth/invites/accept",
      async handler(req, res) {
        if (!requirePost(req, res)) return
        const key = clientKey(req)
        const wait = inviteLimiter.blocked(key)
        if (wait > 0) return tooMany(res, wait)
        const body = await readJson(req)
        if (body === undefined) return refuse(res, 400, "invalid-json")
        const token = typeof body["token"] === "string" ? body["token"] : ""
        const name = typeof body["name"] === "string" ? body["name"].trim() : ""
        const password = typeof body["password"] === "string" ? body["password"] : undefined
        if (token === "" || name === "") return refuse(res, 400, "missing-fields")
        try {
          const accepted = identity.acceptInvite({
            token,
            name,
            ...(password === undefined || password === "" ? {} : { password }),
          })
          inviteLimiter.clear(key)
          let cookies: readonly string[] = []
          if (password !== undefined && password !== "") {
            const email = db.read((tx) => tx.users.get(accepted.userId)?.email)
            if (email !== undefined) {
              const session = identity.login({ email, password })
              if (session !== undefined) {
                cookies = sessionCookies(session.token, randomBytes(24).toString("hex"), secure)
              }
            }
          }
          sendJson(res, 200, { ...accepted, session: cookies.length > 0 }, cookies)
        } catch (error) {
          if (error instanceof StorageError) {
            if (error.code === "storage/not-found") {
              inviteLimiter.fail(key)
              return refuse(res, 404, "invite-not-found")
            }
            if (error.code === "storage/conflict") {
              inviteLimiter.fail(key)
              return refuse(res, 409, "invite-not-usable")
            }
            if (error.code === "storage/invalid-request") return refuse(res, 400, "invalid-password")
          }
          throw error
        }
      },
    },
    ...oidcRoutes,
  ]
}

/**
 * Register the auth routes on a webserver-like service.
 * @param deps - route dependencies.
 * @param webServer - the DSH webserver (`ctx.webServer`), typed structurally.
 * @returns disposers for every route.
 */
export function registerAuthRoutes(deps: AuthRouteDeps, webServer: WebServerLike): readonly (() => void)[] {
  return createAuthRoutes(deps).map((route) => webServer.register({
    kind: "exact",
    path: route.path,
    auth: "anonymous",
    handler: (req, res) => {
      void route.handler(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: "internal" })
        else res.end()
      })
    },
  }))
}
