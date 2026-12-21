/**
 * Authenticated Matter browser transport.
 *
 * PAT mode sends the operator-supplied token only in request headers.
 * Session mode relies on the Matter auth-host HttpOnly `matter_session` cookie,
 * which JavaScript never reads; only the readable double-submit CSRF cookie is
 * copied into `x-matter-csrf` on writes. No browser storage is used.
 */

export type ChannelAuth =
  | { readonly kind: "pat"; readonly token: string }
  | { readonly kind: "session" }

export interface MatterSessionUser {
  readonly userId: string
  readonly workspaceId: string
  readonly role: string
}

export const SESSION_COOKIE = "matter_session"
export const CSRF_COOKIE = "matter_csrf"
export const CSRF_HEADER = "x-matter-csrf"

/** Bounded transport error carrying the HTTP status and Matter error code for UI routing. */
export class ChannelHttpError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = "ChannelHttpError"
    this.status = status
    this.code = code
  }
}

/** Session cookies are host-scoped; only a same-host page can read the CSRF cookie and ride the session. */
export function supportsMatterSession(base: string, pageHostname: string | undefined = typeof window === "undefined" ? undefined : window.location.hostname): boolean {
  if (pageHostname === undefined || pageHostname === "") return false
  try {
    return new URL(base).hostname === pageHostname
  } catch {
    return false
  }
}

/** Read only the named, non-HttpOnly cookie from an explicit document cookie string. */
export function readCookie(name: string, cookieHeader: string = typeof document === "undefined" ? "" : document.cookie): string | undefined {
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=")
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue
    try { return decodeURIComponent(part.slice(eq + 1).trim()) } catch { return undefined }
  }
  return undefined
}

function errorDetails(payload: unknown): { readonly code?: string; readonly message?: string } {
  if (payload === null || typeof payload !== "object") return {}
  const raw = (payload as { readonly error?: unknown }).error
  if (typeof raw === "string") return { code: raw }
  if (raw !== null && typeof raw === "object") {
    const value = raw as { readonly code?: unknown; readonly message?: unknown }
    return {
      ...(typeof value.code === "string" ? { code: value.code } : {}),
      ...(typeof value.message === "string" ? { message: value.message } : {}),
    }
  }
  return {}
}

async function payloadOf(response: Response): Promise<unknown> {
  try { return await response.json() } catch { return undefined }
}

function rejectFor(response: Response, payload: unknown): never {
  const { code, message } = errorDetails(payload)
  throw new ChannelHttpError(message ?? (code === undefined ? `HTTP ${String(response.status)}` : `HTTP ${String(response.status)}: ${code}`), response.status, code)
}

function authHeaders(auth: ChannelAuth, method: "GET" | "POST"): Record<string, string> {
  if (auth.kind === "pat") return { authorization: `Bearer ${auth.token}` }
  if (method === "GET") return {}
  const csrf = readCookie(CSRF_COOKIE)
  return csrf === undefined ? {} : { [CSRF_HEADER]: csrf }
}

function transportFor(auth: ChannelAuth): Pick<RequestInit, "credentials"> {
  return { credentials: auth.kind === "session" ? "include" : "omit" }
}

/** Authenticated GET read model. Session mode never adds an Authorization header. */
export async function channelRequestJson<T = any>(base: string, auth: ChannelAuth, path: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<T> {
  const response = await fetchImpl(`${base}/api/v1/agent-channels${path}`, {
    headers: authHeaders(auth, "GET"), cache: "no-store", ...transportFor(auth),
  })
  const payload = await payloadOf(response) as { readonly ok?: unknown; readonly result?: T } | undefined
  if (!response.ok || payload?.ok !== true) rejectFor(response, payload)
  return payload.result as T
}

/** Authenticated MCP channel action. Session writes require the readable CSRF cookie echoed in a header. */
export async function channelActionRequest(base: string, auth: ChannelAuth, action: string, args: Record<string, unknown>, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<any> {
  const response = await fetchImpl(`${base}/mcp`, {
    method: "POST", ...transportFor(auth), cache: "no-store",
    headers: { "content-type": "application/json", ...authHeaders(auth, "POST") },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action, ...args } } }),
  })
  const payload = await payloadOf(response) as any
  if (!response.ok) rejectFor(response, payload)
  if (payload?.error) throw new ChannelHttpError(payload.error.message ?? "Matter action failed", response.status, payload.error.code)
  if (payload?.result?.isError) throw new ChannelHttpError(payload.result.content?.[0]?.text ?? "Matter action failed", response.status)
  return JSON.parse(payload.result.content[0].text) as unknown
}

/** Authenticate with the existing Matter login endpoint; the HttpOnly cookie is stored only by the browser. */
export async function loginMatterSession(base: string, email: string, password: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(`${base}/matter/auth/login`, {
    method: "POST", credentials: "include", cache: "no-store",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email, password }),
  })
  const payload = await payloadOf(response) as { readonly ok?: unknown } | undefined
  if (!response.ok || payload?.ok !== true) rejectFor(response, payload)
}

export interface MatterOidcStatus {
  readonly enabled: true
  readonly provider: string
  readonly displayName: string
}

/** Discover whether the same-host auth-host exposes browser SSO. A 404 or malformed/disabled response means no SSO button. */
export async function fetchMatterOidcStatus(base: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<MatterOidcStatus | undefined> {
  const response = await fetchImpl(`${base}/matter/auth/oidc/status`, {
    credentials: "include", cache: "no-store", headers: { accept: "application/json" },
  })
  if (response.status === 404) return undefined
  const payload = await payloadOf(response) as Partial<MatterOidcStatus> | undefined
  if (!response.ok || payload?.enabled !== true || typeof payload.provider !== "string" || typeof payload.displayName !== "string") return undefined
  return { enabled: true, provider: payload.provider, displayName: payload.displayName }
}

/** Same-host browser navigation URL. The encrypted state cookie and authorization code exchange stay server-side. */
export function oidcLoginUrl(base: string): string {
  return `${base}/matter/auth/oidc/login`
}

/** Verify and describe the browser's current Matter session; the session token itself is never returned. */
export async function fetchMatterSessionUser(base: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<MatterSessionUser> {
  const response = await fetchImpl(`${base}/matter/auth/me`, {
    credentials: "include", cache: "no-store", headers: { accept: "application/json" },
  })
  const payload = await payloadOf(response) as Partial<MatterSessionUser> | undefined
  if (!response.ok || typeof payload?.userId !== "string" || typeof payload.workspaceId !== "string" || typeof payload.role !== "string") rejectFor(response, payload)
  return { userId: payload.userId, workspaceId: payload.workspaceId, role: payload.role }
}

/** Revoke the server-side session using its cookie and double-submit CSRF token. */
export async function logoutMatterSession(base: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch): Promise<void> {
  const csrf = readCookie(CSRF_COOKIE)
  if (csrf === undefined) throw new ChannelHttpError("缺少 Matter CSRF cookie，无法退出", 403, "csrf")
  const response = await fetchImpl(`${base}/matter/auth/logout`, {
    method: "POST", credentials: "include", cache: "no-store",
    headers: { accept: "application/json", [CSRF_HEADER]: csrf },
  })
  const payload = await payloadOf(response) as { readonly ok?: unknown } | undefined
  if (!response.ok || payload?.ok !== true) rejectFor(response, payload)
}
