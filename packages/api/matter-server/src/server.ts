/**
 * Standalone Matter data server.
 *
 * One Node HTTP server owns one SQLite database and exposes:
 * - `POST /api/<namespace>/<method>` JSON envelope endpoints mirroring the
 *   controller Remote methods;
 * - `GET /api/v1/events?since=N` SSE event stream;
 * - `POST /mcp` MCP Streamable HTTP JSON-RPC endpoint;
 * - `GET /healthz` liveness probe.
 *
 * The server imports no DSH and no LLM package: it is only Matter storage, domain
 * services, identity, authorization and events.
 *
 * @module @matter/matter-server/server
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createAgentChannelService, createChannelScheduler, createChannelWebhookDispatcher } from "@matter/agent-channel"
import { decideRequest } from "@matter/authorize"
import { actionOfEndpoint } from "@matter/authorize"
import { createIdentityService, type IdentityService } from "@matter/identity"
import { createMatterHttpHandler } from "@matter/mcp/http"
import type { OidcConfig } from "@matter/auth-host/routes"
import { createSseHandler, SSE_PATH } from "@matter/realtime-controller/sse"
import { RealtimeService as EventsService } from "@matter/realtime-controller/service"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { authenticate } from "./auth.ts"
import { failure, failureOf, sendEnvelope, sendJson } from "./errors.ts"
import { acquireServerLock, releaseServerLock } from "./lock.ts"
import { createRepoDocsLoop, RepoSyncInProgressError, type MatterRepo, type RepoDocsLoop } from "./repo-docs-loop.ts"
import { createEndpoints, type EndpointContext, type EndpointDefinition } from "./routes.ts"
import { isRecord, ValidationError } from "./validate.ts"

/** Options for starting one standalone Matter service. */
export interface MatterServerOptions {
  /** Bind address; must be one concrete host (no wildcard). Defaults to `127.0.0.1`. */
  readonly host?: string
  /** TCP port; `0` picks an ephemeral port. Defaults to 3211. */
  readonly port?: number
  /** Absolute or relative path of the SQLite database this server owns. */
  readonly dbFile: string
  /** Workspace every request acts in until multi-workspace lands. Defaults to `default`. */
  readonly workspaceId?: string
  /** Exact browser origins allowed for CORS (for example `dsh-app://app` or the Tailscale origin). */
  readonly allowedOrigins?: readonly string[]
  /** Optional OIDC browser SSO configuration; secrets stay in process memory. */
  readonly oidc?: OidcConfig
  /** Repository checkouts synced by the built-in loop; absent disables the watcher. */
  readonly repos?: readonly MatterRepo[]
  /** Tuning for the built-in repository docs loop, mainly for tests. */
  readonly repoDocs?: {
    /** Milliseconds between scheduled ticks; defaults to five minutes. */
    readonly intervalMs?: number
    /** Delay before the first tick after start; defaults to 1.5 seconds. */
    readonly initialDelayMs?: number
    /** Tick summary sink; defaults to `console.info`. */
    readonly log?: (line: string) => void
    /** Warning sink; defaults to `console.warn`. */
    readonly warn?: (line: string) => void
  }
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Agent Channel maintenance loops; both run by default because this server owns the single-writer lock. */
  readonly channelMaintenance?: {
    /** Set `false` when another process owns channel maintenance for the same database. */
    readonly enabled?: boolean
    /** Milliseconds between lease-recovery passes; defaults to 1000. */
    readonly intervalMs?: number
    /** Webhook dispatcher tuning; omitted fields use the dispatcher defaults. */
    readonly webhooks?: {
      readonly intervalMs?: number
      readonly timeoutMs?: number
      readonly maxAttempts?: number
      readonly retryBaseMs?: number
      readonly retryMaxMs?: number
      /** Deployment allowlist of non-public webhook hostnames; empty or omitted denies all non-public targets. */
      readonly allowedHosts?: readonly string[]
    }
    /** Error sink for both loops; defaults to `console.error`. */
    readonly onError?: (error: unknown) => void
  }
}

/** One running server handle. */
export interface RunningMatterServer {
  /** Base URL such as `http://192.168.3.153:3211`. */
  readonly url: string
  /** Bound host. */
  readonly host: string
  /** Bound port. */
  readonly port: number
  /** Open database handle owned by this server. */
  readonly db: MatterDb
  /** Identity service over the same database. */
  readonly identity: IdentityService
  /** Stop accepting requests, close the database and release the lock. */
  close(): Promise<void>
}

/** Wildcard bind addresses refused by the server. */
const WILDCARD_HOSTS = new Set(["", "*", "0.0.0.0", "::", "[::]"])

/** Format one host and port as a URL host authority. */
function authorityOf(host: string, port: number): string {
  const normalized = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
  return `${normalized}:${String(port)}`
}

/** Read and parse one JSON request body with a byte limit. */
async function readJson(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly tooLarge: boolean }> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    bytes += buffer.byteLength
    if (bytes > maxBytes) return { ok: false, tooLarge: true }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString("utf8")
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, tooLarge: false }
  }
}

/**
 * Build the HTTP request handler for one server instance.
 * @param deps - database, identity, workspace, clock and endpoint list.
 * @returns request handler.
 */
export function createRequestHandler(deps: {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly workspaceId: string
  readonly now: () => number
  readonly allowedOrigins?: readonly string[]
  readonly oidc?: OidcConfig
  /** Loop behind `POST /api/v1/repo-docs/sync`; absent answers 404. */
  readonly repoDocsLoop?: RepoDocsLoop
  /** Repository checkouts by `repoId` for reading `source = repo` document bodies. */
  readonly repoRoots?: Readonly<Record<string, string>>
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const endpoints: ReadonlyMap<string, EndpointDefinition> = new Map(
    createEndpoints(deps).map(definition => [definition.endpoint, definition]),
  )
  const realtimeService = new EventsService(deps.db)
  const sseHandler = createSseHandler({
    db: deps.db,
    identity: deps.identity,
    workspaceId: deps.workspaceId,
    service: realtimeService,
    now: deps.now,
  })
  const agentChannelHandler = createMatterHttpHandler({
    db: deps.db,
    workspaceId: deps.workspaceId,
    now: deps.now,
    ...(deps.allowedOrigins === undefined ? {} : { allowedOrigins: deps.allowedOrigins }),
    ...(deps.oidc === undefined ? {} : { oidc: deps.oidc }),
  })

  const handleApi = async (req: IncomingMessage, res: ServerResponse, endpoint: EndpointDefinition | undefined): Promise<void> => {
    if (endpoint === undefined) {
      sendJson(res, 404, { ok: false, error: failure("http/not-found", "unknown endpoint") })
      return
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: failure("http/method-not-allowed", "use POST for Matter API endpoints") })
      return
    }
    const caller = authenticate(deps.identity, deps.workspaceId, req)
    if (caller === undefined) {
      sendJson(res, 401, { ok: false, error: failure("identity/unauthorized", "a valid personal access token is required") })
      return
    }
    const body = await readJson(req)
    if (!body.ok) {
      if (body.tooLarge) {
        sendJson(res, 413, { ok: false, error: failure("http/too-large", "request body exceeds the size limit") })
      } else {
        sendJson(res, 400, { ok: false, error: failure("http/invalid-request", "request body is not valid JSON") })
      }
      return
    }
    try {
      const record = isRecord(body.value) ? body.value : undefined
      if (record === undefined) throw new ValidationError("body", "expected an object with an args object")
      for (const key of Object.keys(record)) {
        if (key !== "args") throw new ValidationError(`body.${key}`, "unexpected field")
      }
      const parsed = endpoint.parse(record["args"])
      const action = actionOfEndpoint(endpoint.endpoint)
      if (action === undefined) {
        sendEnvelope(res, { ok: false, error: failure("http/internal", `no authorization action mapped for ${endpoint.endpoint}`) })
        return
      }
      const decision = decideRequest({ role: caller.role, scopes: caller.scopes, action })
      if (!decision.allowed) {
        sendEnvelope(res, {
          ok: false,
          error: failure("remote-access/denied", decision.reason === "scope"
            ? `token scope may not call ${endpoint.endpoint} (${action})`
            : `role ${caller.role} may not call ${endpoint.endpoint}`, {
            action,
            reason: decision.reason,
          }),
        })
        return
      }
      const ctx: EndpointContext = { ...deps, caller: { actor: caller.actor, role: caller.role, scopes: caller.scopes } }
      const value = await endpoint.run(ctx, parsed)
      sendEnvelope(res, value === undefined ? { ok: true, value: undefined } : { ok: true, value })
    } catch (error) {
      if (error instanceof ValidationError) {
        sendEnvelope(res, { ok: false, error: failure("http/invalid-request", error.message) })
        return
      }
      sendEnvelope(res, { ok: false, error: failureOf(endpoint.namespace, error) })
    }
  }

  const handleRepoDocsSync = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: failure("http/method-not-allowed", "use POST for /api/v1/repo-docs/sync") })
      return
    }
    const caller = authenticate(deps.identity, deps.workspaceId, req)
    if (caller === undefined) {
      sendJson(res, 401, { ok: false, error: failure("identity/unauthorized", "a valid personal access token is required") })
      return
    }
    if (caller.role !== "admin" && caller.role !== "owner") {
      sendJson(res, 403, { ok: false, error: failure("forbidden", `role ${caller.role} may not sync repository documents`) })
      return
    }
    if (deps.repoDocsLoop === undefined) {
      sendJson(res, 404, { ok: false, error: failure("repo_docs_not_enabled", "repo docs sync is not enabled") })
      return
    }
    try {
      const report = await deps.repoDocsLoop.runOnce()
      if (report === undefined) {
        sendJson(res, 404, { ok: false, error: failure("repo_docs_not_enabled", "repo docs sync is not enabled") })
        return
      }
      sendEnvelope(res, { ok: true, value: report })
    } catch (error) {
      if (error instanceof RepoSyncInProgressError) {
        sendJson(res, 409, { ok: false, error: failure("sync_in_progress", error.message) })
        return
      }
      sendJson(res, 500, { ok: false, error: failureOf("repoDocs", error) })
    }
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://matter.invalid")
      if (url.pathname === "/healthz") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendJson(res, 405, { ok: false, error: failure("http/method-not-allowed", "use GET for /healthz") })
          return
        }
        sendJson(res, 200, { ok: true })
        return
      }
      if (url.pathname === SSE_PATH) {
        await sseHandler(req, res)
        return
      }
      const isAgentRoute = url.pathname === "/mcp" || url.pathname === "/channels"
        || url.pathname.startsWith("/matter/auth/")
        || url.pathname === "/api/v1/agent-worker" || url.pathname === "/api/v1/agent-register" || url.pathname === "/api/v1/agent-channels"
        || url.pathname.startsWith("/api/v1/agent-channels/")
        || req.method === "OPTIONS"
      if (isAgentRoute) {
        await agentChannelHandler(req, res)
        return
      }
      if (url.pathname === "/api/v1/repo-docs/sync") {
        await handleRepoDocsSync(req, res)
        return
      }
      if (url.pathname.startsWith("/api/")) {
        const rest = url.pathname.slice("/api/".length)
        const parts = rest.split("/")
        const key = parts.length === 2 ? `${parts[0] ?? ""}/${parts[1] ?? ""}` : ""
        await handleApi(req, res, endpoints.get(key))
        return
      }
      sendJson(res, 404, { ok: false, error: failure("http/not-found", "not found") })
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: failure("http/internal", error instanceof Error ? error.message : "internal error") })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }
}

/**
 * Open one Matter database, start the HTTP server and hold the single-writer lock.
 * @param options - bind address, port, database file, workspace and clock.
 * @returns the running server handle.
 */
export async function startMatterServer(options: MatterServerOptions): Promise<RunningMatterServer> {
  const host = options.host ?? "127.0.0.1"
  if (WILDCARD_HOSTS.has(host.trim())) {
    throw new Error(`--host must be one concrete address, not a wildcard (got "${host}")`)
  }
  const port = options.port ?? 3211
  const workspaceId = options.workspaceId ?? "default"
  const now = options.now ?? Date.now
  acquireServerLock(options.dbFile)
  let db: MatterDb | undefined
  let server: Server | undefined
  let repoDocsLoop: RepoDocsLoop | undefined
  let maintenance: { readonly abort: AbortController; readonly done: readonly Promise<void>[] } | undefined
  try {
    db = openMatterDb({ file: options.dbFile, workspaceId, ...(options.now === undefined ? {} : { now: options.now }) })
    const identity = createIdentityService(db, { now })
    const repoRoots = options.repos === undefined || options.repos.length === 0
      ? undefined
      : Object.fromEntries(options.repos.map(repo => [repo.repoId, repo.root]))
    if (options.repos !== undefined && options.repos.length > 0) {
      const dbHandle = db
      repoDocsLoop = createRepoDocsLoop({
        db: dbHandle,
        workspaceId,
        repos: options.repos,
        now,
        ...(options.repoDocs?.intervalMs === undefined ? {} : { intervalMs: options.repoDocs.intervalMs }),
        ...(options.repoDocs?.initialDelayMs === undefined ? {} : { initialDelayMs: options.repoDocs.initialDelayMs }),
        ...(options.repoDocs?.log === undefined ? {} : { log: options.repoDocs.log }),
        ...(options.repoDocs?.warn === undefined ? {} : { warn: options.repoDocs.warn }),
      })
    }
    const handler = createRequestHandler({
      db, identity, workspaceId, now,
      ...(options.allowedOrigins === undefined ? {} : { allowedOrigins: options.allowedOrigins }),
      ...(options.oidc === undefined ? {} : { oidc: options.oidc }),
      ...(repoDocsLoop === undefined ? {} : { repoDocsLoop }),
      ...(repoRoots === undefined ? {} : { repoRoots }),
    })
    const httpServer = createServer((req, res) => { void handler(req, res) })
    server = httpServer
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => { reject(error) }
      httpServer.once("error", onError)
      httpServer.listen(port, host, () => {
        httpServer.off("error", onError)
        resolve()
      })
    })
    const address = httpServer.address()
    if (address === null || typeof address === "string") throw new Error("matter-server: no bound address")
    const actualPort = address.port
    repoDocsLoop?.start()
    if (options.channelMaintenance?.enabled !== false) {
      const dbHandle = db
      const abort = new AbortController()
      const channels = createAgentChannelService(dbHandle, { workspaceId, now })
      const onError = options.channelMaintenance?.onError
        ?? ((error: unknown): void => { console.error("matter-server: channel maintenance failed", error) })
      const webhooks = options.channelMaintenance?.webhooks
      const scheduler = createChannelScheduler({
        client: channels,
        intervalMs: options.channelMaintenance?.intervalMs ?? 1_000,
        onError,
      })
      const dispatcher = createChannelWebhookDispatcher(dbHandle, {
        ...(webhooks?.intervalMs === undefined ? {} : { intervalMs: webhooks.intervalMs }),
        ...(webhooks?.timeoutMs === undefined ? {} : { timeoutMs: webhooks.timeoutMs }),
        ...(webhooks?.maxAttempts === undefined ? {} : { maxAttempts: webhooks.maxAttempts }),
        ...(webhooks?.retryBaseMs === undefined ? {} : { retryBaseMs: webhooks.retryBaseMs }),
        ...(webhooks?.retryMaxMs === undefined ? {} : { retryMaxMs: webhooks.retryMaxMs }),
        ...(webhooks?.allowedHosts === undefined ? {} : { webhookAllowedHosts: webhooks.allowedHosts }),
        onError,
      })
      maintenance = { abort, done: [scheduler.run(abort.signal), dispatcher.run(abort.signal)] }
    }
    let closed = false
    return {
      url: `http://${authorityOf(host, actualPort)}`,
      host,
      port: actualPort,
      db,
      identity,
      async close() {
        if (closed) return
        closed = true
        maintenance?.abort.abort()
        await Promise.allSettled(maintenance?.done ?? [])
        await repoDocsLoop?.stop()
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve())
          httpServer.closeAllConnections?.()
        })
        db?.close()
        releaseServerLock(options.dbFile)
      },
    }
  } catch (error) {
    maintenance?.abort.abort()
    await Promise.allSettled(maintenance?.done ?? [])
    void repoDocsLoop?.stop()
    server?.close()
    db?.close()
    releaseServerLock(options.dbFile)
    throw error
  }
}
