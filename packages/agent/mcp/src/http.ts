/**
 * LAN-reachable Matter HTTP surfaces:
 * - POST /mcp: per-request authenticated MCP JSON-RPC (Streamable HTTP JSON mode)
 * - POST /api/v1/agent-worker: worker-host-only lease/result RPC
 *
 * TLS termination, VPN/reverse proxy and binding to a LAN interface are
 * deployment choices outside this handler. Every request re-verifies its own
 * Bearer PAT or HttpOnly Matter browser session; no database-file access or
 * process-wide MATTER_TOKEN is used. Session writes also require CSRF; worker
 * RPC remains Bearer PAT + channel.work only.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import { createAgentChannelService, ChannelError, type ChannelMember } from "@matter/agent-channel"
import { OidcClient, createAuthRoutes, cookieOf, CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, type OidcConfig } from "@matter/auth-host/routes"
import { createIdentityService } from "@matter/identity"
import { redeemAgentRegistrationCode } from "@matter/identity-controller/service"
import type { RedeemAgentRegistrationRequest } from "@matter/identity-controller/types"
import { identityFailureOf } from "@matter/identity-controller/errors"
import type { MatterDb } from "@matter/storage"
import { CHANNEL_PANEL_HTML } from "./channel-panel.ts"
import { createMcpHandler, type JsonRpcRequest } from "./index.ts"

export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

export interface MatterHttpOptions {
  readonly db: MatterDb
  readonly workspaceId: string
  readonly now?: () => number
  /** Maximum accepted JSON request body in bytes; defaults to 1 MiB. */
  readonly maxBodyBytes?: number
  /** Exact browser origins allowed for CORS (for example dsh-app://app or http://127.0.0.1:17444); "*" is an explicit opt-in. Exact origins receive credentials support for the Matter session cookie + CSRF header; "*" never does. */
  readonly allowedOrigins?: readonly string[]
  /** Optional OIDC browser SSO provider configuration. Keep client/transaction secrets in process memory, not config.json/logs. */
  readonly oidc?: OidcConfig
  /** Explicit deployment allowlist for non-public webhook receiver hostnames; public hosts stay allowed by default. */
  readonly webhookAllowedHosts?: readonly string[]
}

export interface MatterHttpsOptions extends MatterHttpOptions {
  /** PEM private key bytes or path contents supplied by the deployment. */
  readonly key: string | Buffer
  /** PEM certificate chain supplied by the deployment. */
  readonly cert: string | Buffer
}

const MAX = 1024 * 1024

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const value = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer
    size += value.length
    if (size > max) throw Object.assign(new Error("request body too large"), { status: 413, code: "HTTP_BODY_TOO_LARGE" })
    chunks.push(value)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400, code: "HTTP_BAD_JSON" })
  }
}

function send(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(body) })
  res.end(body)
}

function bearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== "string") return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim()
}

function errorOf(error: unknown): { readonly status: number; readonly body: unknown } {
  if (error instanceof ChannelError) {
    const status = error.code === "channel/forbidden" ? 403
      : error.code === "channel/rate-limited" || error.code === "webhook/replay-throttled" ? 429
        : error.code === "channel/not-found" || error.code === "handoff/not-found" || error.code === "webhook/not-found" || error.code === "approval/not-found" ? 404
          : error.code === "channel/paused" || error.code === "channel/budget-exhausted" || error.code === "channel/depth-exceeded" || error.code === "approval/expired" || error.code.includes("conflict") || error.code.includes("state") || error.code.includes("lease") ? 409 : 400
    return { status, body: { ok: false, error: { code: error.code, message: error.message } } }
  }
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : 500
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "HTTP_INTERNAL"
  return { status, body: { ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } } }
}

/**
 * Build the request handler. Use with any Node HTTP server or the helper below.
 * @param options - database, workspace and clock.
 * @returns async Node request handler.
 */
export function createMatterHttpHandler(options: MatterHttpOptions): HttpHandler {
  const identity = createIdentityService(options.db, options.now === undefined ? {} : { now: options.now })
  const max = options.maxBodyBytes ?? MAX
  const oidc = options.oidc === undefined ? undefined : new OidcClient(options.oidc, options.now === undefined ? {} : { now: options.now })
  const authRoutesBySecure = new Map<boolean, ReturnType<typeof createAuthRoutes>>()
  const authRoutesFor = (secureCookie: boolean) => {
    const cached = authRoutesBySecure.get(secureCookie)
    if (cached !== undefined) return cached
    const created = createAuthRoutes({ db: options.db, identity, workspaceId: options.workspaceId, secureCookie, ...(options.now === undefined ? {} : { now: options.now }), ...(oidc === undefined ? {} : { oidc }) })
    authRoutesBySecure.set(secureCookie, created)
    return created
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://matter.invalid")
      const requestOrigin = typeof req.headers.origin === "string" ? req.headers.origin : undefined
      const allowedOrigins = options.allowedOrigins ?? []
      const allowedOrigin = requestOrigin !== undefined && (allowedOrigins.includes("*") || allowedOrigins.includes(requestOrigin))
        ? (allowedOrigins.includes("*") ? "*" : requestOrigin) : undefined
      if (allowedOrigin !== undefined) {
        res.setHeader("access-control-allow-origin", allowedOrigin)
        res.setHeader("vary", "Origin")
        if (allowedOrigin !== "*") res.setHeader("access-control-allow-credentials", "true")
      }
      if (req.method === "OPTIONS") {
        if (allowedOrigin === undefined) { send(res, 403, { ok: false, error: { code: "cors/forbidden", message: "origin is not allowed" } }); return }
        res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS")
        res.setHeader("access-control-allow-headers", "authorization, content-type, accept, x-matter-csrf")
        res.setHeader("access-control-max-age", "600")
        res.writeHead(204)
        res.end()
        return
      }
      const secureCookie = Boolean((req.socket as { readonly encrypted?: boolean }).encrypted)
      const authRoute = authRoutesFor(secureCookie).find(route => route.method === req.method && route.path === url.pathname)
      if (authRoute !== undefined) { await authRoute.handler(req, res); return }
      if (req.method === "GET" && url.pathname === "/channels") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(CHANNEL_PANEL_HTML)
        return
      }
      const isPost = req.method === "POST" && (url.pathname === "/mcp" || url.pathname === "/api/v1/agent-worker")
      const isRegister = req.method === "POST" && url.pathname === "/api/v1/agent-register"
      const isReadModel = req.method === "GET" && (url.pathname === "/api/v1/agent-channels" || url.pathname.startsWith("/api/v1/agent-channels/"))
      if (!isPost && !isReadModel && !isRegister) {
        send(res, 404, { ok: false, error: { code: "HTTP_NOT_FOUND", message: "POST /mcp, POST /api/v1/agent-worker, POST /api/v1/agent-register or GET /api/v1/agent-channels..." } })
        return
      }
      if (isRegister) {
        const raw = await readJson(req, max)
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
          send(res, 400, { ok: false, error: { code: "http/invalid-request", message: "registration body must be one JSON object" } })
          return
        }
        try {
          const result = redeemAgentRegistrationCode(
            options.db,
            { workspaceId: options.workspaceId, ...(options.now === undefined ? {} : { now: options.now }) },
            raw as unknown as RedeemAgentRegistrationRequest,
          )
          send(res, 201, { ok: true, result })
        } catch (error: unknown) {
          const mapped = identityFailureOf(error)
          if (mapped === undefined) throw error
          const status = mapped.code === "identity/forbidden" ? 403
            : mapped.code === "identity/not-found" ? 404
              : mapped.code === "identity/conflict" ? 409 : 400
          send(res, status, { ok: false, error: { code: mapped.code, message: mapped.message } })
        }
        return
      }
      const token = bearer(req)
      const verified = token === undefined ? undefined : identity.verifyPersonalToken({ token })
      const sessionToken = token === undefined ? cookieOf(req, SESSION_COOKIE) : undefined
      const session = sessionToken === undefined ? undefined : identity.verifySession({ token: sessionToken })
      const userId = verified?.userId ?? session?.userId
      const principal = userId === undefined ? undefined : identity.resolvePrincipal({ workspaceId: options.workspaceId, userId })
      if (userId === undefined || principal === undefined) {
        send(res, 401, { ok: false, error: { code: "unauthorized", message: "a valid personal access token or Matter session cookie is required" } })
        return
      }
      const authKind = verified === undefined ? "session" as const : "pat" as const
      const scopes = verified?.scopes ?? []
      if (authKind === "session" && req.method === "POST") {
        const csrfCookie = cookieOf(req, CSRF_COOKIE)
        const header = req.headers[CSRF_HEADER]
        const csrfHeader = typeof header === "string" ? header : header?.[0]
        if (csrfCookie === undefined || csrfHeader === undefined || csrfCookie !== csrfHeader) {
          send(res, 403, { ok: false, error: { code: "csrf/forbidden", message: "session-authenticated mutation requires matching x-matter-csrf" } })
          return
        }
      }
      const member: ChannelMember = { memberId: userId, role: principal.role }
      const channels = createAgentChannelService(options.db, { validateMembers: true,
        workspaceId: options.workspaceId,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }),
      })
      if (req.method === "GET" && url.pathname === "/api/v1/agent-channels/events") {
        if (scopes.length > 0 && !scopes.includes("channel.read")) {
          send(res, 403, { ok: false, error: { code: "forbidden", message: "channel event stream requires PAT scope channel.read" } })
          return
        }
        const rawSince = Number(url.searchParams.get("since") ?? "0")
        let cursor = Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform",
          connection: "keep-alive", "x-accel-buffering": "no",
        })
        res.write(`retry: 1000\nevent: ready\ndata: ${JSON.stringify({ since: cursor })}\n\n`)
        let ticks = 0
        let timer: ReturnType<typeof setInterval> | undefined
        const stop = (end: boolean): void => {
          if (timer !== undefined) { clearInterval(timer); timer = undefined }
          if (end && !res.writableEnded) res.end()
        }
        // Re-verify the credential that opened this stream on every tick. Logout,
        // token revocation, account disable or workspace removal must end an
        // already-open stream instead of only blocking future connections.
        const activeMember = (): ChannelMember | undefined => {
          try {
            let currentUserId: string | undefined
            let currentScopes: readonly string[]
            if (authKind === "pat") {
              if (token === undefined) return undefined
              const current = identity.verifyPersonalToken({ token })
              if (current === undefined) return undefined
              currentUserId = current.userId
              currentScopes = current.scopes
            } else {
              if (sessionToken === undefined) return undefined
              const current = identity.verifySession({ token: sessionToken })
              if (current === undefined) return undefined
              currentUserId = current.userId
              currentScopes = []
            }
            if (currentScopes.length > 0 && !currentScopes.includes("channel.read")) return undefined
            const currentPrincipal = identity.resolvePrincipal({ workspaceId: options.workspaceId, userId: currentUserId })
            if (currentPrincipal === undefined) return undefined
            return { memberId: currentUserId, role: currentPrincipal.role }
          } catch {
            return undefined
          }
        }
        const tick = (): void => {
          if (res.destroyed || res.writableEnded) return
          try {
            const active = activeMember()
            if (active === undefined) { stop(true); return }
            const rows = options.db.read(tx => tx.outbox.since(cursor, 200))
            for (const row of rows) {
              cursor = Math.max(cursor, row.seq)
              if (!row.type.startsWith("channel/") && !row.type.startsWith("handoff/")) continue
              const payload = row.payload !== null && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {}
              const channelId = typeof payload["channelId"] === "string" ? payload["channelId"] : undefined
              if (channelId === undefined) continue
              const visible = options.db.read((tx) => {
                const channel = tx.agentChannels.get(channelId)
                return channel !== undefined && channel.workspaceId === options.workspaceId
                  && tx.channelParticipants.get(channelId, active.memberId) !== undefined
              })
              if (!visible) continue
              res.write(`id: ${String(row.seq)}\nevent: channel-event\ndata: ${JSON.stringify({ seq: row.seq, type: row.type, channelId, at: row.at, payload })}\n\n`)
            }
            if (++ticks % 15 === 0) res.write(": keepalive\n\n")
          } catch {
            stop(true)
          }
        }
        tick()
        if (res.writableEnded || res.destroyed) return
        timer = setInterval(tick, 250)
        if (typeof timer.unref === "function") timer.unref()
        req.once("close", () => stop(false))
        return
      }
      if (isReadModel) {
        // Model/UI-facing read model: non-empty PAT scopes need channel.read,
        // then the domain enforces participant membership on every resource.
        if (scopes.length > 0 && !scopes.includes("channel.read")) {
          send(res, 403, { ok: false, error: { code: "forbidden", message: "channel read API requires PAT scope channel.read" } })
          return
        }
        if (url.pathname === "/api/v1/agent-channels") {
          send(res, 200, { ok: true, result: { channels: channels.listChannels(member) } })
          return
        }
        const parts = url.pathname.slice("/api/v1/agent-channels/".length).split("/").map(part => decodeURIComponent(part))
        const channelId = parts[0] ?? ""
        if (channelId === "") {
          send(res, 400, { ok: false, error: { code: "HTTP_BAD_REQUEST", message: "channelId is required" } })
          return
        }
        if (parts.length === 1) {
          const detail = channels.getChannel(member, channelId)
          let dispatcherHealth: ReturnType<typeof channels.getDispatcherHealth> | undefined
          if (scopes.length === 0 || scopes.includes("channel.manage")) {
            try { dispatcherHealth = channels.getDispatcherHealth(member, channelId) } catch (error) {
              if (!(error instanceof ChannelError) || error.code !== "channel/forbidden") throw error
            }
          }
          send(res, 200, {
            ok: true,
            result: {
              channel: detail.channel, participants: detail.participants,
              handoffs: channels.listHandoffs(member, channelId), usage: channels.listUsage(member, channelId), cursor: channels.getCursor(member, channelId),
              webhooks: channels.listWebhooks(member, channelId), webhookDeliveries: channels.listWebhookDeliveries(member, channelId), webhookAlerts: channels.listWebhookAlerts(member, channelId), approvals: channels.listApprovals(member, channelId),
              workers: channels.listWorkers(member, channelId),
              ...(dispatcherHealth === undefined ? {} : { dispatcherHealth }),
            },
          })
          return
        }
        if (parts.length === 2 && parts[1] === "messages") {
          const sinceRaw = Number(url.searchParams.get("since") ?? "0")
          const limitRaw = Number(url.searchParams.get("limit") ?? "50")
          if (!Number.isFinite(sinceRaw) || sinceRaw < 0 || !Number.isFinite(limitRaw) || limitRaw < 1) {
            send(res, 400, { ok: false, error: { code: "HTTP_BAD_QUERY", message: "since must be >= 0 and limit >= 1" } })
            return
          }
          send(res, 200, { ok: true, result: channels.readMessages(member, channelId, { since: Math.floor(sinceRaw), limit: Math.floor(limitRaw) }) })
          return
        }
        send(res, 404, { ok: false, error: { code: "HTTP_NOT_FOUND", message: "unknown channel read endpoint" } })
        return
      }
      const body = await readJson(req, max)
      if (url.pathname === "/mcp") {
        const handler = createMcpHandler({
          db: options.db, workspaceId: options.workspaceId,
          resolveToken: () => token,
          ...(authKind === "session" ? { resolveCaller: () => ({ actor: { kind: "member" as const, actorId: userId, workspaceId: options.workspaceId }, role: principal.role, scopes: [] as readonly string[] }) } : {}),
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }),
        })
        if (body === null || typeof body !== "object" || Array.isArray(body)) {
          send(res, 400, { ok: false, error: { code: "HTTP_BAD_REQUEST", message: "MCP request must be one JSON-RPC object" } })
          return
        }
        send(res, 200, handler(body as JsonRpcRequest))
        return
      }

      // Worker-host-only RPC. Requires a deliberately separate channel.work PAT scope.
      if (authKind !== "pat" || !scopes.includes("channel.work")) {
        send(res, 403, { ok: false, error: { code: "forbidden", message: "worker RPC requires PAT scope channel.work" } })
        return
      }
      if (body === null || typeof body !== "object" || Array.isArray(body)) {
        send(res, 400, { ok: false, error: { code: "HTTP_BAD_REQUEST", message: "worker RPC body must be object" } })
        return
      }
      const args = body as Record<string, unknown>
      const text = (key: string): string => {
        const value = args[key]
        if (typeof value !== "string") throw Object.assign(new Error(`worker RPC needs string ${key}`), { status: 400, code: "WORKER_BAD_REQUEST" })
        return value
      }
      const number = (key: string): number => {
        const value = args[key]
        if (typeof value !== "number") throw Object.assign(new Error(`worker RPC needs number ${key}`), { status: 400, code: "WORKER_BAD_REQUEST" })
        return value
      }
      const operation = text("operation")
      let result: unknown
      switch (operation) {
        case "registerWorker": result = channels.registerWorker(member, {
          ...(typeof args["workerId"] === "string" ? { workerId: args["workerId"] } : {}),
          ...(typeof args["runtime"] === "string" ? { runtime: args["runtime"] } : {}),
        }); break
        case "heartbeatWorker": result = channels.heartbeatWorker(member, {
          ...(typeof args["workerId"] === "string" ? { workerId: args["workerId"] } : {}),
          ...(typeof args["runtime"] === "string" ? { runtime: args["runtime"] } : {}),
        }); break
        case "inbox": result = channels.inbox(member); break
        case "readMessages": {
          const channelId = text("channelId")
          result = channels.readMessages(member, channelId, {
            ...(typeof args["since"] === "number" ? { since: number("since") } : {}),
            ...(typeof args["limit"] === "number" ? { limit: number("limit") } : {}),
          }).messages
          break
        }
        case "accept": result = channels.accept(member, { requestId: text("requestId"), handoffId: text("handoffId") }); break
        case "heartbeat": result = channels.heartbeat(member, text("handoffId"), number("leaseVersion")); break
        case "release": result = channels.release(member, { requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion") }); break
        case "complete": result = channels.complete(member, {
          requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion"), bodyMd: text("bodyMd"),
          ...(args["usage"] === undefined ? {} : { usage: args["usage"] as never }),
          ...(typeof args["sessionId"] === "string" ? { sessionId: args["sessionId"] } : {}),
          ...(typeof args["provider"] === "string" ? { provider: args["provider"] } : {}),
          ...(typeof args["workerId"] === "string" ? { workerId: args["workerId"] } : {}),
        }); break
        case "fail": {
          if (typeof args["retryable"] !== "boolean") throw Object.assign(new Error("worker RPC needs boolean retryable"), { status: 400, code: "WORKER_BAD_REQUEST" })
          result = channels.fail(member, {
            requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion"),
            errorCode: text("errorCode"), errorMessage: typeof args["errorMessage"] === "string" ? args["errorMessage"] : undefined,
            retryable: args["retryable"],
            ...(args["usage"] === undefined ? {} : { usage: args["usage"] as never }),
            ...(typeof args["sessionId"] === "string" ? { sessionId: args["sessionId"] } : {}),
            ...(typeof args["provider"] === "string" ? { provider: args["provider"] } : {}),
            ...(typeof args["workerId"] === "string" ? { workerId: args["workerId"] } : {}),
          } as never)
          break
        }
        case "requestPermission":
          result = channels.requestPermission(member, {
            requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion"),
            ...(typeof args["toolCallId"] === "string" ? { toolCallId: args["toolCallId"] } : {}),
            ...(typeof args["toolKind"] === "string" ? { toolKind: args["toolKind"] } : {}),
            ...(typeof args["toolTitle"] === "string" ? { toolTitle: args["toolTitle"] } : {}),
          }); break
        case "permissionDecision": result = channels.permissionDecision(member, text("handoffId"), number("leaseVersion"), text("approvalId")); break
        case "cancelPermission":
          result = channels.cancelPermission(member, { handoffId: text("handoffId"), leaseVersion: number("leaseVersion"), approvalId: text("approvalId"), reason: text("reason") as never }); break
        default:
          send(res, 400, { ok: false, error: { code: "WORKER_UNKNOWN_OPERATION", message: `unknown worker operation: ${operation}` } })
          return
      }
      send(res, 200, { ok: true, result })
    } catch (error: unknown) {
      const failure = errorOf(error)
      send(res, failure.status, failure.body)
    }
  }
}

/**
 * Create a Node HTTP server for the authenticated LAN surfaces.
 * @param options - database, workspace and clock.
 * @returns an unbound server; caller chooses host/port and TLS proxy.
 */
export function createMatterHttpServer(options: MatterHttpOptions): Server {
  const handler = createMatterHttpHandler(options)
  return createServer((req, res) => { void handler(req, res).catch((error: unknown) => {
    if (!res.headersSent) send(res, 500, { ok: false, error: { code: "HTTP_INTERNAL", message: error instanceof Error ? error.message : String(error) } })
  }) })
}


/**
 * Create a TLS-terminating Node HTTPS server with the same authenticated routes.
 * The deployment owns certificate issuance, rotation, key permissions and binding.
 * @param options - database/workspace plus PEM key and certificate.
 * @returns an unbound HTTPS server.
 */
export function createMatterHttpsServer(options: MatterHttpsOptions): Server {
  const handler = createMatterHttpHandler(options)
  return createHttpsServer({ key: options.key, cert: options.cert }, (req, res) => {
    void handler(req, res).catch((error: unknown) => {
      if (!res.headersSent) send(res, 500, { ok: false, error: { code: "HTTP_INTERNAL", message: error instanceof Error ? error.message : String(error) } })
    })
  })
}
