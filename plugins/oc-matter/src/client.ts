/**
 * Minimal fetch-based Matter HTTP client.
 *
 * Speaks the same protocol as `@matter/matter-http-client`: POST
 * `/api/<namespace>/<method>` with `{ args }`, a Bearer personal token, the
 * service's JSON envelope, and per-call timeouts. Kept dependency-free so the
 * plugin can be installed from its own directory without workspace links.
 *
 * @module @matter/oc-matter/client
 */

import { MatterCallError, PLUGIN_ERROR_CODES, type MatterResult } from "./errors.js"

/** Options for one client instance. */
export interface MatterHttpClientOptions {
  /** Normalized HTTP(S) origin. */
  readonly baseUrl: string
  /** Bearer token read before each request. */
  readonly token: string
  /** Fetch implementation override, mainly for tests. */
  readonly fetchImpl?: typeof fetch
  /** Whole-request timeout in milliseconds; defaults to 30000. */
  readonly timeoutMs?: number
}

/** One parsed Matter HTTP response. */
export interface MatterHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Parsed envelope, when the body is a valid envelope. */
  readonly envelope?: MatterResult<unknown>
  /** Raw body text for diagnostics. */
  readonly text: string
}

/** Narrow a parsed JSON value to a Matter envelope. */
export function parseEnvelope(value: unknown): MatterResult<unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as { readonly ok?: unknown; readonly value?: unknown; readonly error?: unknown }
  if (record.ok === true) return { ok: true, value: record.value }
  if (record.ok === false && typeof record.error === "object" && record.error !== null) {
    const failure = record.error as { readonly code?: unknown; readonly message?: unknown; readonly details?: unknown }
    if (typeof failure.code === "string" && typeof failure.message === "string") {
      return {
        ok: false,
        error: {
          code: failure.code,
          message: failure.message,
          ...(failure.details === undefined ? {} : { details: failure.details }),
        },
      }
    }
  }
  return undefined
}

/** Typed HTTP client for one Matter data service. */
export class MatterHttpClient {
  /** Normalized service origin. */
  readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: MatterHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "")
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  /** Send one authenticated request and return the raw response. */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set("authorization", `Bearer ${this.token}`)
    const signal = init.signal ?? AbortSignal.timeout(this.timeoutMs)
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, signal })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new MatterCallError(PLUGIN_ERROR_CODES.unreachable, `Matter service request failed: ${message}`)
    }
  }

  /** Call one API endpoint and return the raw HTTP answer with its envelope. */
  async callRaw(endpoint: string, args: Record<string, unknown>): Promise<MatterHttpResponse> {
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
      throw new MatterCallError(PLUGIN_ERROR_CODES.unreachable, `Matter service response failed: ${message}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      throw new MatterCallError(
        PLUGIN_ERROR_CODES.invalidResponse,
        `Matter service answered non-JSON (HTTP ${String(response.status)})`,
      )
    }
    const envelope = parseEnvelope(parsed)
    if (envelope === undefined) {
      throw new MatterCallError(
        PLUGIN_ERROR_CODES.invalidResponse,
        `Matter service answered an invalid envelope (HTTP ${String(response.status)})`,
      )
    }
    return { status: response.status, envelope, text }
  }

  /** Call one endpoint and unwrap its success value. */
  async call<T>(endpoint: string, args: Record<string, unknown>): Promise<T> {
    const result = await this.callRaw(endpoint, args)
    if (result.envelope?.ok === true) return result.envelope.value as T
    if (result.envelope?.ok === false) throw new MatterCallError(result.envelope.error.code, result.envelope.error.message, result.envelope.error.details)
    throw new MatterCallError(PLUGIN_ERROR_CODES.invalidResponse, "Matter service returned no envelope")
  }
}
