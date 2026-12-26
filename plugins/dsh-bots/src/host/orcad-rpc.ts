/**
 * Local Orca runtime RPC transport for OrcaAdapter orcad mode.
 *
 * The installed Orca runtime (orcad/desktop) exposes an NDJSON RPC frame
 * protocol over a local Unix socket or WebSocket: one line per request
 * `{ id, authToken, method, params }` and one response line
 * `{ id, ok: true, result }` / `{ id, ok: false, error }` (newline-terminated).
 * `orca.orcadUrl` is an http(s) or ws(s) URL; http(s) is converted to ws(s).
 * The runtime token is resolved per call from `ctx.credentials` and is sent
 * only inside the authenticated frame; it is never logged or persisted.
 */
import { randomUUID } from 'node:crypto'

/** Stable error raised by the Orca runtime RPC transport. */
export class OrcadRpcError extends Error {
  /**
   * @param code - stable runtime/transport error code.
   * @param message - bounded diagnostic without credentials.
   * @param retryable - whether a retry may succeed.
   * @param details - optional bounded details.
   */
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'OrcadRpcError'
  }
}

/** Options for one RPC call. */
export interface OrcadRpcCallOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

/** Transport contract; tests may inject a fake implementation. */
export interface OrcadRpcTransport {
  call(method: string, params?: unknown, options?: OrcadRpcCallOptions): Promise<unknown>
  close?(): void
}

/** Minimal structural WebSocket client used by the default transport. */
export interface OrcadWebSocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { readonly data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: (() => void) | null
  send(data: string): void
  close(): void
}

/** Constructor shape for a WebSocket implementation (global or injected test double). */
export type OrcadWebSocketCtor = new (url: string) => OrcadWebSocketLike

/** Default transport options. */
export interface WebSocketOrcadTransportOptions {
  readonly url: string
  readonly authToken: string | (() => Promise<string | undefined> | string | undefined)
  readonly requestTimeoutMs?: number
  readonly WebSocketImpl?: OrcadWebSocketCtor
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize an Orca runtime URL to its WebSocket endpoint. http(s) maps to ws(s).
 * @param raw - configured orcadUrl value.
 * @returns normalized ws(s) URL.
 */
export function normalizeOrcadWsUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) throw new OrcadRpcError('orca_url_missing', 'Orca runtime URL is not configured', false)
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new OrcadRpcError('orca_invalid_url', 'Orca runtime URL is invalid', false)
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new OrcadRpcError('orca_invalid_url', 'Orca runtime URL must not embed credentials', false)
  }
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:'
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:'
  else if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new OrcadRpcError('orca_invalid_url', 'Orca runtime URL must use http, https, ws, or wss', false)
  }
  return parsed.toString()
}

/** Alias used by OrcaAdapter for URL validation and transport construction. */
export const normalizeOrcadRpcUrl = normalizeOrcadWsUrl

function retryableForCode(code: string, details?: Record<string, unknown>): boolean {
  if (details !== undefined && typeof details.retryable === 'boolean') return details.retryable
  return /unavailable|timeout|timed_out|busy|overload|queue_overloaded|closed|network|transport/i.test(code)
}

/** Whether an Orca RPC/transport error code is transient and retryable. */
export function orcadErrorRetryable(code: string, details?: Record<string, unknown>): boolean {
  const lowered = code.toLowerCase()
  if (/unauthorized|forbidden|auth_failed|invalid_auth_token/.test(lowered)) return false
  return retryableForCode(code, details)
}

function decodeMessageData(data: unknown): Promise<string> {
  if (typeof data === 'string') return Promise.resolve(data)
  if (data instanceof ArrayBuffer) return Promise.resolve(new TextDecoder().decode(new Uint8Array(data)))
  if (ArrayBuffer.isView(data)) {
    return Promise.resolve(new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)))
  }
  if (typeof data === 'object' && data !== null && typeof (data as { text?: unknown }).text === 'function') {
    return (data as { text(): Promise<string> }).text()
  }
  return Promise.resolve(String(data))
}

/** WebSocket NDJSON implementation of the local Orca RPC transport. */
export class WebSocketOrcadTransport implements OrcadRpcTransport {
  private readonly wsUrl: string
  private readonly requestTimeoutMs: number
  private readonly WebSocketImpl: OrcadWebSocketCtor | undefined

  /**
   * @param options - runtime URL, token provider, timeout and optional WebSocket implementation.
   */
  constructor(private readonly options: WebSocketOrcadTransportOptions) {
    this.wsUrl = normalizeOrcadWsUrl(options.url)
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000
    this.WebSocketImpl = options.WebSocketImpl
      ?? (globalThis as unknown as { readonly WebSocket?: OrcadWebSocketCtor }).WebSocket
  }

  private async token(): Promise<string> {
    const raw = typeof this.options.authToken === 'string' ? this.options.authToken : await this.options.authToken()
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length === 0) {
      throw new OrcadRpcError('orca_credential_missing', 'Orca runtime credential is not available', false)
    }
    return trimmed
  }

  async call(method: string, params?: unknown, options: OrcadRpcCallOptions = {}): Promise<unknown> {
    const Ctor = this.WebSocketImpl
    if (Ctor === undefined) {
      throw new OrcadRpcError('orca_transport_unavailable', 'WebSocket transport is not available in this runtime', false)
    }
    if (options.signal?.aborted === true) {
      throw new OrcadRpcError('orca_aborted', 'Orca RPC call was aborted', true)
    }
    const authToken = await this.token()
    const id = randomUUID()
    const timeoutMs = Math.max(1, options.timeoutMs ?? this.requestTimeoutMs)
    return await new Promise<unknown>((resolve, reject) => {
      let settled = false
      let socket: OrcadWebSocketLike
      let buffer = ''
      const finish = (outcome: { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: OrcadRpcError }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        try {
          socket?.close()
        } catch {
          // Socket may already be closed.
        }
        if (outcome.ok) resolve(outcome.value)
        else reject(outcome.error)
      }
      const timer = setTimeout(() => {
        finish({ ok: false, error: new OrcadRpcError('orca_rpc_timeout', `Orca RPC ${method} timed out`, true) })
      }, timeoutMs)
      timer.unref?.()
      const onAbort = (): void => {
        finish({ ok: false, error: new OrcadRpcError('orca_aborted', `Orca RPC ${method} was aborted`, true) })
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        socket = new Ctor(this.wsUrl)
      } catch (error) {
        finish({ ok: false, error: new OrcadRpcError('orca_transport_error', error instanceof Error ? error.message : 'Orca transport failed to open', true) })
        return
      }
      socket.onopen = () => {
        try {
          const frame = JSON.stringify({ id, authToken, method, params }) + '\n'
          socket.send(frame)
        } catch (error) {
          finish({ ok: false, error: new OrcadRpcError('orca_transport_error', error instanceof Error ? error.message : 'Orca transport write failed', true) })
        }
      }
      socket.onerror = () => {
        finish({ ok: false, error: new OrcadRpcError('orca_transport_error', `Orca RPC ${method} connection failed`, true) })
      }
      socket.onclose = () => {
        finish({ ok: false, error: new OrcadRpcError('orca_transport_closed', `Orca RPC ${method} connection closed before responding`, true) })
      }
      socket.onmessage = (event) => {
        void decodeMessageData(event.data).then((chunk) => {
          if (settled) return
          buffer += chunk
          let newline = buffer.indexOf('\n')
          while (newline >= 0) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (line.length > 0) {
              let frame: unknown
              try {
                frame = JSON.parse(line)
              } catch {
                finish({ ok: false, error: new OrcadRpcError('orca_invalid_response', `Orca RPC ${method} returned invalid JSON`, false) })
                return
              }
              if (isRecord(frame) && '_keepalive' in frame) {
                newline = buffer.indexOf('\n')
                continue
              }
              if (!isRecord(frame) || frame.id !== id) {
                newline = buffer.indexOf('\n')
                continue
              }
              if (frame.ok === false || (isRecord(frame.error) && !('result' in frame))) {
                const errorRaw = isRecord(frame.error) ? frame.error : {}
                const code = typeof errorRaw.code === 'string' && errorRaw.code.length > 0 ? errorRaw.code : 'orca_rpc_error'
                const message = typeof errorRaw.message === 'string' && errorRaw.message.length > 0 ? errorRaw.message : `Orca RPC ${method} failed`
                const details = isRecord(errorRaw.data) ? errorRaw.data : undefined
                finish({ ok: false, error: new OrcadRpcError(code, message, retryableForCode(code, details), details) })
                return
              }
              if ('result' in frame) {
                finish({ ok: true, value: frame.result })
                return
              }
              finish({ ok: true, value: frame })
              return
            }
            newline = buffer.indexOf('\n')
          }
        }).catch(() => {
          finish({ ok: false, error: new OrcadRpcError('orca_invalid_response', `Orca RPC ${method} returned an unreadable message`, false) })
        })
      }
    })
  }

  /** No persistent connection is held between calls. */
  close(): void {}
}

/** Whether a signal is already aborted (helper avoids TS property narrowing). */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** Constructor options for the optional HTTP JSON RPC bridge transport. */
export interface HttpOrcadTransportOptions {
  readonly url: string
  readonly authToken: string | (() => Promise<string | undefined> | string | undefined)
  readonly requestTimeoutMs?: number
  readonly fetch?: typeof globalThis.fetch
}

/**
 * Optional HTTP POST JSON-RPC transport for deployments that expose the Orca
 * runtime RPC bridge behind `orca.orcadUrl` (`POST <url>/rpc`, body
 * `{ id, authToken, method, params }`, response `{ id, ok, result|error }`).
 * The default installed Orca runtime speaks the WebSocket NDJSON transport
 * above; this bridge contract exists for deployment adapters/proxies and
 * local fake HTTP contract tests.
 */
export class HttpOrcadTransport implements OrcadRpcTransport {
  private readonly url: string
  private readonly requestTimeoutMs: number
  private readonly fetchImpl: typeof globalThis.fetch

  /**
   * @param options - bridge URL, token provider, timeout and fetch implementation.
   */
  constructor(private readonly options: HttpOrcadTransportOptions) {
    const raw = options.url.trim()
    if (raw.length === 0) throw new OrcadRpcError('orca_url_missing', 'Orca runtime URL is not configured', false)
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new OrcadRpcError('orca_invalid_url', 'Orca runtime URL is invalid', false)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new OrcadRpcError('orca_invalid_url', 'Orca HTTP bridge URL must use http or https', false)
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      throw new OrcadRpcError('orca_invalid_url', 'Orca runtime URL must not embed credentials', false)
    }
    if (parsed.pathname === '/' || parsed.pathname.length === 0) parsed.pathname = '/rpc'
    this.url = parsed.toString()
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000
    this.fetchImpl = options.fetch ?? globalThis.fetch
  }

  private async token(): Promise<string> {
    const raw = typeof this.options.authToken === 'string' ? this.options.authToken : await this.options.authToken()
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length === 0) {
      throw new OrcadRpcError('orca_credential_missing', 'Orca runtime credential is not available', false)
    }
    return trimmed
  }

  async call(method: string, params?: unknown, options: OrcadRpcCallOptions = {}): Promise<unknown> {
    if (options.signal?.aborted === true) {
      throw new OrcadRpcError('orca_aborted', 'Orca RPC call was aborted', true)
    }
    const authToken = await this.token()
    const id = randomUUID()
    const timeoutMs = Math.max(1, options.timeoutMs ?? this.requestTimeoutMs)
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    let response: Response
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ id, authToken, method, params }) + '\n',
        signal,
      })
    } catch (error) {
      if (isAborted(options.signal)) {
        throw new OrcadRpcError('orca_aborted', `Orca RPC ${method} was aborted`, true)
      }
      const nameOf = error instanceof Error ? error.name : ''
      throw new OrcadRpcError(
        nameOf === 'TimeoutError' || nameOf === 'AbortError' ? 'orca_rpc_timeout' : 'orca_transport_error',
        nameOf === 'TimeoutError' || nameOf === 'AbortError'
          ? `Orca RPC ${method} timed out`
          : `Orca RPC ${method} transport failed`,
        true,
      )
    }
    let text: string
    try {
      text = await response.text()
    } catch {
      throw new OrcadRpcError('orca_transport_error', `Orca RPC ${method} response could not be read`, true)
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new OrcadRpcError('orca_auth_failed', 'Orca runtime rejected the credential', false)
      }
      if (response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500) {
        throw new OrcadRpcError('orca_upstream_unavailable', `Orca RPC ${method} returned HTTP ${response.status}`, true)
      }
      throw new OrcadRpcError('orca_invalid_argument', `Orca RPC ${method} was rejected (HTTP ${response.status})`, false)
    }
    const line = text.split('\n').map(item => item.trim()).find(item => item.length > 0)
    if (line === undefined) throw new OrcadRpcError('orca_empty_response', `Orca RPC ${method} returned an empty response`, true)
    let frame: unknown
    try {
      frame = JSON.parse(line)
    } catch {
      throw new OrcadRpcError('orca_invalid_response', `Orca RPC ${method} returned invalid JSON`, false)
    }
    if (isRecord(frame) && frame.ok === false) {
      const errorRaw = isRecord(frame.error) ? frame.error : {}
      const code = typeof errorRaw.code === 'string' && errorRaw.code.length > 0 ? errorRaw.code : 'orca_rpc_error'
      const message = typeof errorRaw.message === 'string' && errorRaw.message.length > 0 ? errorRaw.message : `Orca RPC ${method} failed`
      const details = isRecord(errorRaw.data) ? errorRaw.data : undefined
      throw new OrcadRpcError(code, message, retryableForCode(code, details), details)
    }
    if (isRecord(frame) && frame.id !== undefined && frame.id !== id) {
      throw new OrcadRpcError('orca_invalid_response', `Orca RPC ${method} returned a mismatched response id`, false)
    }
    if (isRecord(frame) && 'result' in frame) return frame.result
    if (isRecord(frame) && isRecord(frame.error)) {
      const maybeError = frame.error
      const code = typeof maybeError.code === 'string' ? maybeError.code : 'orca_rpc_error'
      throw new OrcadRpcError(code, typeof maybeError.message === 'string' ? maybeError.message : `Orca RPC ${method} failed`, retryableForCode(code))
    }
    return frame
  }
}
