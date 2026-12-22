/**
 * Server-Sent Events transport for the outbox stream (`GET /api/v1/events`).
 *
 * The Remote stream (`matterEvents/follow`) and this route read the same cursor
 * and emit the same frames; the difference is only the carrier. An external HTTP
 * client connects with a Bearer PAT or the `matter_session` cookie, passes its
 * cursor as `?since=N`, and receives one SSE event per wire frame:
 *
 * ```text
 * id: 12
 * event: issue/changed
 * data: {"seq":12,...}
 * ```
 *
 * The role is re-read on every event, not at connect time: revoking the token or
 * changing the membership stops delivery on the next event instead of waiting for
 * a reconnect. The SSE connection is anonymous at the DSH webserver layer because
 * Matter verifies its own credentials here, exactly like the auth routes.
 *
 * @module @matter/realtime-controller/sse
 */

import type { IncomingMessage, ServerResponse } from "node:http"
import { decideRequest } from "@matter/authorize"
import type { MatterEvent } from "@matter/events"
import type { IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { eventVisible } from "./visibility.ts"
import type { EventFrameDto } from "./dto.ts"
import { RealtimeService, frameOf } from "./service.ts"

/** Caller facts resolved from one request. */
interface SseCaller {
  /** Account id for team-scope predicates. */
  readonly userId: string
  readonly role: MemberRole
  /** Token scopes; undefined for a browser session or a full-role PAT. */
  readonly scopes?: readonly string[]
}

/** Path the SSE route is registered under. */
export const SSE_PATH = "/api/v1/events"

/** Cookie carrying the browser session token (same name as `@matter/auth-host`). */
export const MATTER_SESSION_COOKIE = "matter_session"

/** Structural slice of DSH's `webServer` used to register the route. */
export interface SseWebServer {
  register(route: {
    readonly kind: "exact"
    readonly path: string
    readonly auth?: "anonymous" | "required" | "deny"
    readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Dependencies for the SSE handler. */
export interface SseHandlerDeps {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly workspaceId: string
  /** Shared stream orchestration; defaults to a fresh one over `db`. */
  readonly service?: RealtimeService
  /** Sleep between empty polls, in milliseconds; defaults to 500. */
  readonly pollMs?: number
  /** Clock for reset frames. */
  readonly now?: () => number
}

/** Handler serving one SSE connection. */
export type SseHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

/**
 * Read one request header.
 * @param req - incoming request.
 * @param name - lower-case header name.
 * @returns header value, or `undefined`.
 */
function headerOf(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  return typeof value === "string" ? value : value?.[0]
}

/**
 * Read one cookie off a request.
 * @param req - incoming request.
 * @param name - cookie name.
 * @returns decoded value, or `undefined`.
 */
function cookieOf(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie
  if (header === undefined) return undefined
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(eq + 1).trim())
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Resolve the caller's workspace role and token scopes from a PAT or the
 * session cookie.
 * @param req - incoming request.
 * @param deps - identity service and workspace.
 * @returns the role and optional scopes, or `undefined` when unauthenticated or not a member.
 */
function callerOf(req: IncomingMessage, deps: SseHandlerDeps): SseCaller | undefined {
  const authorization = headerOf(req, "authorization")
  const bearer = authorization === undefined ? undefined : /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1]?.trim()
  let userId: string | undefined
  let scopes: readonly string[] | undefined
  if (bearer !== undefined && bearer !== "") {
    const verified = deps.identity.verifyPersonalToken({ token: bearer })
    if (verified === undefined) return undefined
    userId = verified.userId
    if (verified.scopes.length > 0) scopes = verified.scopes
  } else {
    const cookie = cookieOf(req, MATTER_SESSION_COOKIE)
    if (cookie !== undefined && cookie !== "") userId = deps.identity.verifySession({ token: cookie })?.userId
  }
  if (userId === undefined) return undefined
  const role = deps.identity.resolvePrincipal({ workspaceId: deps.workspaceId, userId })?.role
  if (role === undefined) return undefined
  return scopes === undefined ? { userId, role } : { userId, role, scopes }
}

/** Whether one resolved caller may view resources at all. */
function canView(caller: SseCaller): boolean {
  return decideRequest({
    role: caller.role,
    action: "resource.view",
    ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
  }).allowed
}

/**
 * Serialize one frame as an SSE event.
 * @param frame - wire frame.
 * @returns event block including its terminating blank line.
 */
export function sseFrame(frame: EventFrameDto): string {
  return `id: ${String(frame.seq)}\nevent: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`
}

/**
 * Send one JSON error response.
 * @param res - response.
 * @param status - HTTP status.
 * @param error - error code.
 */
function sendError(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  })
  res.end(JSON.stringify({ error }))
}

/**
 * Build the SSE handler.
 * @param deps - database, identity, workspace and timing.
 * @returns handler answering one HTTP request.
 */
export function createSseHandler(deps: SseHandlerDeps): SseHandler {
  const service = deps.service ?? new RealtimeService(deps.db)
  const pollMs = deps.pollMs ?? 500
  const now = deps.now ?? Date.now

  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendError(res, 405, "method-not-allowed")
      return
    }
    const initial = callerOf(req, deps)
    if (initial === undefined) {
      sendError(res, 401, "unauthorized")
      return
    }
    if (!canView(initial)) {
      sendError(res, 403, "forbidden")
      return
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" })
      res.end()
      return
    }

    const url = new URL(req.url ?? SSE_PATH, "http://matter.invalid")
    const rawSince = Number(url.searchParams.get("since") ?? "0")
    const since = Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0

    const abort = new AbortController()
    res.on("close", () => { abort.abort() })
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    })

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n")
    }, 15_000)
    if (typeof heartbeat.unref === "function") heartbeat.unref()

    // Re-read the caller on every event so revocation, role, scope and team
    // changes land without reconnecting; channel events also require participation.
    const visible = (event: MatterEvent): boolean => {
      const caller = callerOf(req, deps)
      return caller !== undefined && canView(caller)
        && eventVisible(deps.db, deps.workspaceId, {
          userId: caller.userId,
          role: caller.role,
          ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
        }, event)
        && service.canSeeChannelEvent(event, caller.userId)
    }

    try {
      for await (const frame of service.follow({
        since,
        signal: abort.signal,
        pollMs,
        now,
        visible,
      })) {
        if (abort.signal.aborted || res.writableEnded) break
        if (!res.write(sseFrame(frame))) {
          await new Promise<void>((resolve) => {
            const done = (): void => { res.off("drain", done); resolve() }
            res.once("drain", done)
            abort.signal.addEventListener("abort", () => { res.off("drain", done); resolve() }, { once: true })
          })
        }
      }
    } catch {
      // A dropped client ends the stream; there is nothing to report on a dead socket.
    } finally {
      clearInterval(heartbeat)
      if (!res.writableEnded) res.end()
    }
  }
}

/**
 * Register the SSE route on a webserver-like service.
 * @param deps - database, identity, workspace and timing.
 * @param webServer - the DSH webserver (`ctx.webServer`), typed structurally.
 * @returns disposer removing the route.
 */
export function registerSseRoute(deps: SseHandlerDeps, webServer: SseWebServer): () => void {
  const handler = createSseHandler(deps)
  return webServer.register({
    kind: "exact",
    path: SSE_PATH,
    auth: "anonymous",
    handler: (req, res) => {
      void handler(req, res).catch(() => {
        if (!res.headersSent) sendError(res, 500, "internal")
        else res.end()
      })
    },
  })
}
