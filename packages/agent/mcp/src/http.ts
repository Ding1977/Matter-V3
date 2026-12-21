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
import { OidcClient, createAuthRoutes, cookieOf, CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, type OidcConfig } from "@matter/auth-host"
import { createIdentityService } from "@matter/identity"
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
      const authRoutes = createAuthRoutes({ db: options.db, identity, workspaceId: options.workspaceId, secureCookie, ...(options.now === undefined ? {} : { now: options.now }), ...(oidc === undefined ? {} : { oidc }) })
      const authRoute = authRoutes.find(route => route.method === req.method && route.path === url.pathname)
      if (authRoute !== undefined) { await authRoute.handler(req, res); return }
      if (req.method === "GET" && url.pathname === "/channels") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(CHANNEL_PANEL_HTML)
        return
      }
      const isPost = req.method === "POST" && (url.pathname === "/mcp" || url.pathname === "/api/v1/agent-worker")
      const isReadModel = req.method === "GET" && (url.pathname === "/api/v1/agent-channels" || url.pathname.startsWith("/api/v1/agent-channels/"))
      if (!isPost && !isReadModel) {
        send(res, 404, { ok: false, error: { code: "HTTP_NOT_FOUND", message: "POST /mcp, POST /api/v1/agent-worker or GET /api/v1/agent-channels..." } })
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
      const channels = createAgentChannelService(options.db, {
        workspaceId: options.workspaceId,
        ...(options.now === undefined ? {} : { now: options.now }),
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
        const tick = (): void => {
          if (res.destroyed) return
          const rows = options.db.read(tx => tx.outbox.since(cursor, 200))
          for (const row of rows) {
            cursor = Math.max(cursor, row.seq)
            if (!row.type.startsWith("channel/") && !row.type.startsWith("handoff/")) continue
            const payload = row.payload !== null && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {}
            const channelId = typeof payload["channelId"] === "string" ? payload["channelId"] : undefined
            if (channelId === undefined) continue
            const visible = options.db.read(tx => tx.channelParticipants.get(channelId, member.memberId) !== undefined)
            if (!visible) continue
            res.write(`id: ${String(row.seq)}\nevent: channel-event\ndata: ${JSON.stringify({ seq: row.seq, type: row.type, channelId, at: row.at, payload })}\n\n`)
          }
          if (++ticks % 15 === 0) res.write(": keepalive\n\n")
        }
        tick()
        const timer = setInterval(tick, 250)
        if (typeof timer.unref === "function") timer.unref()
        req.once("close", () => clearInterval(timer))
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
          try { dispatcherHealth = channels.getDispatcherHealth(member, channelId) } catch (error) {
            if (!(error instanceof ChannelError) || error.code !== "channel/forbidden") throw error
          }
          send(res, 200, {
            ok: true,
            result: {
              channel: detail.channel, participants: detail.participants,
              handoffs: channels.listHandoffs(member, channelId), usage: channels.listUsage(member, channelId), cursor: channels.getCursor(member, channelId),
              webhooks: channels.listWebhooks(member, channelId), webhookDeliveries: channels.listWebhookDeliveries(member, channelId), webhookAlerts: channels.listWebhookAlerts(member, channelId), approvals: channels.listApprovals(member, channelId),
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
        case "complete": result = channels.complete(member, {
          requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion"), bodyMd: text("bodyMd"),
          ...(args["usage"] === undefined ? {} : { usage: args["usage"] as never }),
        }); break
        case "fail": {
          if (typeof args["retryable"] !== "boolean") throw Object.assign(new Error("worker RPC needs boolean retryable"), { status: 400, code: "WORKER_BAD_REQUEST" })
          result = channels.fail(member, {
            requestId: text("requestId"), handoffId: text("handoffId"), leaseVersion: number("leaseVersion"),
            errorCode: text("errorCode"), errorMessage: typeof args["errorMessage"] === "string" ? args["errorMessage"] : undefined,
            retryable: args["retryable"],
            ...(args["usage"] === undefined ? {} : { usage: args["usage"] as never }),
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

// ---------------------------------------------------------------------------
// Backward-compatible minimal MCP HTTP transport. The extended Matter HTTP
// handler above adds authenticated read models, Worker RPC and session auth;
// this lower-level endpoint remains available to callers that only need POST /mcp.
// ---------------------------------------------------------------------------

/** Options for the HTTP MCP endpoint. */
export interface McpHttpOptions {
  /** Open Matter database. */
  readonly db: MatterDb
  /** Workspace every call acts in. */
  readonly workspaceId: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Maximum accepted request body in bytes; defaults to 1 MiB. */
  readonly maxBodyBytes?: number
}

/** Request handler answering HTTP requests. */
export type McpHttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

/** Write one JSON-RPC or error response. */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  })
  res.end(JSON.stringify(body))
}

/** Write one JSON-RPC error response. */
function sendRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  sendJson(res, status, { jsonrpc: "2.0", id: null, error: { code, message } })
}

/** Extract the bearer token from the request. */
function bearerOf(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  const value = typeof header === "string" ? header : header?.[0]
  if (value === undefined) return undefined
  const token = /^Bearer\s+(.+)$/i.exec(value.trim())?.[1]?.trim()
  return token === undefined || token === "" ? undefined : token
}

/** Read a bounded JSON body from the request. */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<{ readonly kind: "ok"; readonly text: string } | { readonly kind: "too-large" } | { readonly kind: "failed" }> {
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
      bytes += buffer.byteLength
      if (bytes > maxBytes) return { kind: "too-large" }
      chunks.push(buffer)
    }
  } catch {
    return { kind: "failed" }
  }
  return { kind: "ok", text: Buffer.concat(chunks).toString("utf8") }
}

/**
 * Build the HTTP MCP handler over one database.
 * @param options - database, workspace, clock and body limit.
 * @returns handler answering `POST /mcp` (other methods get 405).
 */
export function createMcpHttpHandler(options: McpHttpOptions): McpHttpHandler {
  const { db, workspaceId } = options
  const now = options.now ?? Date.now
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const identity = createIdentityService(db, { now })

  return async (req, res) => {
    if (req.method !== "POST") {
      sendRpcError(res, 405, -32600, "method not allowed: use POST /mcp")
      return
    }
    const token = bearerOf(req)
    if (token === undefined) {
      sendRpcError(res, 401, -32001, "unauthorized: a valid personal access token is required")
      return
    }
    const verified = identity.verifyPersonalToken({ token })
    if (verified === undefined || identity.resolvePrincipal({ workspaceId, userId: verified.userId }) === undefined) {
      sendRpcError(res, 401, -32001, "unauthorized: a valid personal access token is required")
      return
    }

    const body = await readBody(req, maxBodyBytes)
    if (body.kind === "too-large") {
      sendRpcError(res, 413, -32600, "request body too large")
      return
    }
    if (body.kind === "failed") {
      sendRpcError(res, 400, -32700, "parse error")
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body.text) as unknown
    } catch {
      sendRpcError(res, 400, -32700, "parse error")
      return
    }
    if (Array.isArray(parsed) || typeof parsed !== "object" || parsed === null || typeof (parsed as { method?: unknown }).method !== "string") {
      sendRpcError(res, 400, -32600, "invalid request")
      return
    }
    const request = parsed as JsonRpcRequest
    const handler = createMcpHandler({ db, workspaceId, now, resolveToken: () => token })
    if (!("id" in request) || request.id === undefined) {
      handler(request)
      res.writeHead(202, { "cache-control": "no-store", connection: "close" })
      res.end()
      return
    }
    sendJson(res, 200, handler(request))
  }
}
