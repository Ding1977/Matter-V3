/**
 * HTTP JSON client for the standalone Matter data service.
 *
 * The wire envelope matches the client-facing `RemoteResult` shape used by the
 * panels (`{ ok: true, value }` or `{ ok: false, error }`), so a remote backend
 * and a local backend expose the same results to their callers. Transport and
 * envelope failures become {@link MatterRemoteError}; domain failures keep the
 * server's stable `code`, `message` and `details`.
 *
 * @module @matter/matter-http-client
 */

/** Structured error body carried in a failed envelope. */
export interface MatterErrorBody {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details?: unknown
}

/**
 * One domain failure a controller projects for every Matter transport: the DSH
 * Remote adapter and the standalone data service publish the same code, message
 * and details for the same domain failure.
 */
export interface RemoteFailure {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details: Record<string, unknown>
}

/** One HTTP response envelope. */
export type MatterResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MatterErrorBody }

/** Domain or transport failure raised by a client call. */
export class MatterRemoteError extends Error {
  /** Stable failure code as published by the service or the client transport. */
  readonly code: string
  /** Structured detail fields carried beside the code. */
  readonly details: unknown

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   * @param details - structured details, when any.
   */
  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = new.target.name
    this.code = code
    this.details = details
  }
}

/** Token source: a fixed string or a function read before every request. */
export type TokenSource = string | (() => string | undefined)

/** Options for {@link MatterHttpClient}. */
export interface MatterHttpClientOptions {
  /** Base HTTP(S) origin of the Matter service, for example `http://192.168.3.153:3211`. */
  readonly baseUrl: string
  /** Bearer token source; read on every call so a rotated token applies immediately. */
  readonly token: TokenSource
  /** Fetch implementation override, mainly for tests. */
  readonly fetch?: typeof fetch
  /** Whole-request timeout in milliseconds; defaults to 30000. */
  readonly timeoutMs?: number
}

/** Normalize one base URL and reject values without an HTTP(S) origin. */
function normalizeBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new MatterRemoteError("http/invalid-request", `invalid Matter service URL: ${value}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MatterRemoteError("http/invalid-request", `Matter service URL must use HTTP(S): ${value}`)
  }
  return url.toString().replace(/\/+$/, "")
}

/** Narrow an unknown JSON value to an envelope. */
function envelopeOf(value: unknown): MatterResult<unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as { readonly ok?: unknown; readonly value?: unknown; readonly error?: unknown }
  if (record.ok === true) return { ok: true, value: record.value }
  if (record.ok === false && typeof record.error === "object" && record.error !== null) {
    const failure = record.error as { readonly code?: unknown; readonly message?: unknown; readonly details?: unknown }
    if (typeof failure.code === "string" && typeof failure.message === "string") {
      return { ok: false, error: { code: failure.code, message: failure.message, ...(failure.details === undefined ? {} : { details: failure.details }) } }
    }
  }
  return undefined
}

/**
 * Typed HTTP JSON client for one Matter data service.
 */
export class MatterHttpClient {
  /** Normalized service origin without a trailing slash. */
  readonly baseUrl: string
  private readonly token: TokenSource
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  /**
   * @param options - service URL, token source and transport overrides.
   */
  constructor(options: MatterHttpClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.token = options.token
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  /** Resolve the bearer token for one request. */
  private tokenOf(): string {
    const value = typeof this.token === "function" ? this.token() : this.token
    if (value === undefined || value.trim() === "") {
      throw new MatterRemoteError("identity/unauthorized", "no Matter personal token is configured")
    }
    return value
  }

  /**
   * Send one authenticated HTTP request and return the raw response.
   * @param path - path starting with `/`, including any query string.
   * @param init - fetch options; headers cannot override authorization.
   * @returns the fetch response with a live body stream.
   */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = this.tokenOf()
    const headers = new Headers(init.headers)
    headers.set("authorization", `Bearer ${token}`)
    const signal = init.signal ?? AbortSignal.timeout(this.timeoutMs)
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, signal })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new MatterRemoteError("http/transport-failed", `Matter service request failed: ${message}`)
    }
  }

  /**
   * Call one endpoint and return its raw envelope.
   * @param endpoint - `<namespace>/<method>`.
   * @param args - named arguments matching the endpoint parameters.
   * @returns the parsed envelope.
   */
  async callRaw<T>(endpoint: string, args: Record<string, unknown>): Promise<MatterResult<T>> {
    const response = await this.request(`/api/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ args }),
    })
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new MatterRemoteError("http/transport-failed", `Matter service response failed: ${message}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      throw new MatterRemoteError("http/invalid-response", `Matter service answered non-JSON (HTTP ${String(response.status)})`)
    }
    const envelope = envelopeOf(parsed)
    if (envelope === undefined) {
      throw new MatterRemoteError("http/invalid-response", `Matter service answered an invalid envelope (HTTP ${String(response.status)})`)
    }
    return envelope as MatterResult<T>
  }

  /**
   * Call one endpoint and unwrap success.
   * @param endpoint - `<namespace>/<method>`.
   * @param args - named arguments matching the endpoint parameters.
   * @returns the endpoint value.
   * @throws MatterRemoteError with the service's code, message and details on failure.
   */
  async call<T>(endpoint: string, args: Record<string, unknown>): Promise<T> {
    const result = await this.callRaw<T>(endpoint, args)
    if (!result.ok) throw new MatterRemoteError(result.error.code, result.error.message, result.error.details)
    return result.value
  }
}

/**
 * Create a client bound to one service URL and token source.
 * @param options - service URL, token source and transport overrides.
 * @returns the client.
 */
export function createMatterHttpClient(options: MatterHttpClientOptions): MatterHttpClient {
  return new MatterHttpClient(options)
}

/** Turn a synchronous backend interface into one whose methods may return promises. */
export type AsyncBackend<T> = {
  readonly [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => R | Promise<Awaited<R>> : T[K]
}
