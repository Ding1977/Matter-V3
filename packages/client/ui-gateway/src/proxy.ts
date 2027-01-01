/**
 * Same-origin admin proxy from the DSH webserver to the loopback
 * `@matter/llm-gateway` `/admin/*` API.
 *
 * The browser panel never talks to `127.0.0.1:4320` directly: the gateway only
 * accepts loopback requests whose Origin is the gateway itself. This proxy runs
 * on the Host, drops the browser Origin and Cookie headers, adds the configured
 * admin key when present, and forwards only whitelisted admin paths.
 *
 * @module @matter/ui-gateway/proxy
 */

import type { IncomingMessage, ServerResponse } from "node:http"

/** Path prefix registered on the DSH webserver. */
export const PROXY_PREFIX = "/matter/gateway"

/** Default gateway admin origin. */
export const DEFAULT_GATEWAY_URL = "http://127.0.0.1:4320"

/** Environment variable carrying the optional gateway admin key. */
export const DEFAULT_ADMIN_KEY_ENV = "MATTER_GATEWAY_ADMIN_KEY"

/** Default upstream timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** Largest request body forwarded to the gateway. */
export const MAX_REQUEST_BODY_BYTES = 256 * 1024

/** Largest gateway response buffered and relayed to the browser. */
export const MAX_RESPONSE_BODY_BYTES = 8 * 1024 * 1024

/** Proxy configuration resolved by the Host entry. */
export interface GatewayProxyOptions {
  /** Gateway origin; only literal loopback HTTP(S) origins are accepted. */
  readonly gatewayUrl?: string
  /** Environment variable name holding the optional admin key. */
  readonly adminKeyEnv?: string
  /** Upstream timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Fetch implementation override for tests. */
  readonly fetchImpl?: typeof fetch
  /** Environment map override for tests; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** Minimal webserver registration contract used by the Host entry. */
export interface GatewayWebServerLike {
  register(route: {
    readonly kind: "exact" | "prefix"
    readonly path: string
    readonly auth?: "anonymous" | "required" | "deny"
    readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** One validated forwarding target. */
export interface ResolvedAdminRequest {
  /** Path on the gateway including `/admin`. */
  readonly path: string
  /** Serialized query string without the leading `?`, or empty. */
  readonly search: string
}

/** Rejection produced before any upstream request is made. */
export interface ProxyRejection {
  readonly status: 400 | 403 | 404 | 405 | 413
  readonly code: string
  readonly message: string
}

/** Result of validating one browser request against the admin whitelist. */
export type ResolveAdminResult =
  | { readonly ok: true; readonly route: ResolvedAdminRequest; readonly method: string }
  | { readonly ok: false; readonly rejection: ProxyRejection }

interface RouteSpec {
  readonly path: string
  readonly methods: readonly string[]
  readonly query?: readonly string[]
}

const ROUTES: Readonly<Record<string, RouteSpec>> = {
  bootstrap: { path: "/admin/bootstrap", methods: ["GET"], query: ["days"] },
  overview: { path: "/admin/overview", methods: ["GET"], query: ["days"] },
  usage: { path: "/admin/usage", methods: ["GET"], query: ["days"] },
  balance: { path: "/admin/balance", methods: ["GET"] },
  providers: { path: "/admin/providers", methods: ["GET", "POST", "PATCH"] },
  models: { path: "/admin/models", methods: ["GET", "POST", "PATCH"], query: ["provider"] },
  keys: { path: "/admin/keys", methods: ["GET", "POST"] },
  "catalog/refresh": { path: "/admin/catalog/refresh", methods: ["POST"] },
}

const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/**
 * Normalize a configured gateway origin, accepting only credential-free HTTP(S)
 * loopback origins. Unsafe values fall back to {@link DEFAULT_GATEWAY_URL}.
 * @param value - configured origin candidate.
 * @returns normalized origin without a trailing slash.
 */
export function normalizeGatewayUrl(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_GATEWAY_URL
  const trimmed = value.trim()
  if (trimmed === "") return DEFAULT_GATEWAY_URL
  try {
    const url = new URL(trimmed)
    if (url.username !== "" || url.password !== "") return DEFAULT_GATEWAY_URL
    if (url.protocol !== "http:" && url.protocol !== "https:") return DEFAULT_GATEWAY_URL
    const host = url.hostname
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") return DEFAULT_GATEWAY_URL
    if (url.pathname !== "/" && url.pathname !== "") return DEFAULT_GATEWAY_URL
    return url.origin
  } catch {
    return DEFAULT_GATEWAY_URL
  }
}

function malformed(): ResolveAdminResult {
  return { ok: false, rejection: { status: 400, code: "invalid_path", message: "invalid proxy path" } }
}

function notFound(): ResolveAdminResult {
  return { ok: false, rejection: { status: 404, code: "not_found", message: "not found" } }
}

/**
 * Validate one browser request against the admin whitelist and map it onto the
 * gateway's `/admin/*` path.
 * @param method - HTTP method.
 * @param rawPathname - pathname received on the DSH webserver, starting with {@link PROXY_PREFIX}.
 * @param rawSearch - query string, with or without a leading `?`.
 * @returns the forwarding target or a safe rejection.
 */
export function resolveAdminRequest(method: string, rawPathname: string, rawSearch = ""): ResolveAdminResult {
  const upper = method.toUpperCase()
  if (rawPathname !== PROXY_PREFIX && !rawPathname.startsWith(`${PROXY_PREFIX}/`)) return notFound()
  const relative = rawPathname === PROXY_PREFIX ? "" : rawPathname.slice(PROXY_PREFIX.length + 1)
  if (relative === "") return notFound()
  if (relative.includes("\\") || relative.includes("%2f") || relative.includes("%2F") || relative.includes("%5c") || relative.includes("%5C")) {
    return malformed()
  }
  const segments = relative.split("/")
  if (segments.some(segment => segment === "" || segment === "." || segment === "..")) return malformed()

  let spec: RouteSpec | undefined
  let path: string
  const joined = segments.join("/")
  if (segments.length === 1) {
    spec = ROUTES[segments[0] ?? ""]
    if (spec === undefined) return notFound()
    path = spec.path
  } else if (segments.length === 2 && segments[0] === "keys") {
    let id: string
    try {
      id = decodeURIComponent(segments[1] ?? "")
    } catch {
      return malformed()
    }
    if (!KEY_ID.test(id)) return malformed()
    spec = { path: `/admin/keys/${encodeURIComponent(id)}`, methods: ["DELETE"] }
    path = spec.path
  } else if (ROUTES[joined] !== undefined) {
    spec = ROUTES[joined]
    path = spec.path
  } else {
    return notFound()
  }

  if (!spec.methods.includes(upper)) {
    return { ok: false, rejection: { status: 405, code: "method_not_allowed", message: "method not allowed" } }
  }

  const incoming = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch)
  const forwarded = new URLSearchParams()
  for (const name of spec.query ?? []) {
    const value = incoming.get(name)
    if (value === null || value === "") continue
    if (value.length > 128) return { ok: false, rejection: { status: 400, code: "invalid_request", message: `invalid ${name}` } }
    forwarded.set(name, value)
  }
  if (spec.path === "/admin/overview" || spec.path === "/admin/usage" || spec.path === "/admin/bootstrap") {
    const days = forwarded.get("days")
    if (days !== null && !/^\d{1,3}$/.test(days)) {
      return { ok: false, rejection: { status: 400, code: "invalid_request", message: "invalid days" } }
    }
  }
  const search = forwarded.toString()
  return { ok: true, route: { path, search }, method: upper }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  })
  res.end(JSON.stringify(body))
}

/** Gateway-shaped error envelope used by the proxy itself. */
export function proxyError(code: string, message: string, type = "invalid_request_error"): Record<string, unknown> {
  return { error: { message, type, code } }
}

async function readBody(req: IncomingMessage): Promise<{ readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly tooLarge: boolean }> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer
    total += buffer.length
    if (total > MAX_REQUEST_BODY_BYTES) return { ok: false, tooLarge: true }
    chunks.push(buffer)
  }
  return { ok: true, body: Buffer.concat(chunks) }
}

function adminKeyOf(options: GatewayProxyOptions): string | undefined {
  const env = options.env ?? process.env
  const name = typeof options.adminKeyEnv === "string" && options.adminKeyEnv.trim() !== ""
    ? options.adminKeyEnv.trim()
    : DEFAULT_ADMIN_KEY_ENV
  const raw = env[name]
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  return trimmed === "" ? undefined : trimmed
}

function sanitizeText(text: string, adminKey: string | undefined): string {
  if (adminKey === undefined || adminKey === "") return text
  return text.split(adminKey).join("[redacted]")
}

function errorMessageOf(buffer: Buffer, status: number): string {
  const text = buffer.toString("utf8")
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) {
      const error = parsed.error
      if (isRecord(error) && typeof error.message === "string" && error.message.trim() !== "") return error.message.trim().slice(0, 300)
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") return parsed.message.trim().slice(0, 300)
    }
  } catch {
    // Non-JSON upstream error: only report the status, never raw upstream text.
  }
  return `gateway answered ${String(status)}`
}

/**
 * Create the Node HTTP handler that proxies whitelisted admin endpoints.
 * @param options - gateway origin, admin key environment and timeout overrides.
 * @returns request handler suitable for `http.createServer` or a webserver route.
 */
export function createGatewayAdminProxy(options: GatewayProxyOptions = {}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const gatewayUrl = normalizeGatewayUrl(options.gatewayUrl)
  const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(Math.max(Math.round(options.timeoutMs), 100), 120_000)
    : DEFAULT_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  return async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase()
    let url: URL
    try {
      url = new URL(req.url ?? "/", "http://localhost")
    } catch {
      sendJson(res, 400, proxyError("invalid_request", "invalid request URL"))
      return
    }
    const resolved = resolveAdminRequest(method, url.pathname, url.search)
    if (!resolved.ok) {
      const rejection = resolved.rejection
      const extra: Record<string, string> = rejection.status === 405 ? { allow: "GET, POST, PATCH, DELETE" } : {}
      sendJson(res, rejection.status, proxyError(rejection.code, rejection.message), extra)
      return
    }

    let body: Buffer | undefined
    if (method === "POST" || method === "PATCH" || method === "DELETE") {
      let read: Awaited<ReturnType<typeof readBody>>
      try {
        read = await readBody(req)
      } catch {
        sendJson(res, 400, proxyError("invalid_request", "request body could not be read"))
        return
      }
      if (!read.ok) {
        if (read.tooLarge) {
          sendJson(res, 413, proxyError("request_too_large", "request body is too large"))
          return
        }
      } else {
        body = read.body
      }
    }

    const adminKey = adminKeyOf(options)
    const headers: Record<string, string> = {
      accept: "application/json",
      "cache-control": "no-store",
    }
    if (body !== undefined && body.length > 0) headers["content-type"] = "application/json"
    if (adminKey !== undefined) headers.authorization = `Bearer ${adminKey}`

    const target = new URL(resolved.route.path, `${gatewayUrl}/`)
    if (resolved.route.search !== "") target.search = resolved.route.search

    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, timeoutMs)
    let upstream: Response
    try {
      upstream = await fetchImpl(target, {
        method,
        headers,
        ...(body === undefined || body.length === 0 ? {} : { body: new Uint8Array(body) }),
        redirect: "error",
        signal: controller.signal,
      })
    } catch (error) {
      clearTimeout(timer)
      if (controller.signal.aborted) {
        sendJson(res, 504, proxyError("gateway_timeout", "gateway admin request timed out", "api_error"))
        return
      }
      const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")
      sendJson(
        res,
        aborted ? 504 : 502,
        proxyError(aborted ? "gateway_timeout" : "gateway_unreachable", aborted ? "gateway admin request timed out" : "gateway admin endpoint is unreachable", "api_error"),
      )
      return
    }
    clearTimeout(timer)

    const declaredLength = Number(upstream.headers.get("content-length") ?? "0")
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BODY_BYTES) {
      sendJson(res, 502, proxyError("gateway_response_too_large", "gateway admin response is too large", "api_error"))
      return
    }
    let responseBody: Buffer
    try {
      const arrayBuffer = await upstream.arrayBuffer()
      responseBody = Buffer.from(arrayBuffer)
    } catch {
      sendJson(res, 502, proxyError("gateway_unreachable", "gateway admin response could not be read", "api_error"))
      return
    }
    if (responseBody.length > MAX_RESPONSE_BODY_BYTES) {
      sendJson(res, 502, proxyError("gateway_response_too_large", "gateway admin response is too large", "api_error"))
      return
    }
    if (!res.headersSent && !res.destroyed) {
      const bodyText = sanitizeText(responseBody.toString("utf8"), adminKey)
      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
        "cache-control": "no-store",
      })
      res.end(bodyText)
    }
  }
}

/**
 * Register the admin proxy route on a DSH webserver-like service.
 * @param webServer - webserver service exposing `register`.
 * @param options - gateway origin, admin key environment and timeout overrides.
 * @returns disposer removing the route.
 */
export function registerGatewayProxy(webServer: GatewayWebServerLike, options: GatewayProxyOptions = {}): () => void {
  const handler = createGatewayAdminProxy(options)
  return webServer.register({
    kind: "prefix",
    path: PROXY_PREFIX,
    auth: "required",
    handler: (req, res) => {
      void handler(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, proxyError("gateway_proxy_error", "gateway admin proxy failed", "api_error"))
        else if (!res.writableEnded && !res.destroyed) res.end()
      })
    },
  })
}
