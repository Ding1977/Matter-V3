/** Authenticated SSE consumption with reconnect/backoff and last-event-seq resume. No browser storage is used. */

import type { ChannelAuth } from "./channel-auth.ts"

export interface ChannelEventFrame {
  readonly seq: number
  readonly type: string
  readonly channelId: string
  readonly at: number
  readonly payload: Readonly<Record<string, unknown>>
}

export type ChannelStreamState = "connecting" | "live" | "reconnecting"

export interface ChannelEventStreamOptions {
  readonly baseUrl: string
  readonly auth: ChannelAuth
  readonly since?: number
  readonly signal: AbortSignal
  readonly onEvent: (frame: ChannelEventFrame) => void
  readonly onState?: (state: ChannelStreamState, failureCount: number, error?: unknown) => void
  readonly fetchImpl?: typeof globalThis.fetch
  readonly retryBaseMs?: number
  readonly retryMaxMs?: number
}

/** Parse one complete SSE block. Returns a validated channel event, or undefined for ready/keepalive/other events. */
export function parseChannelEventBlock(block: string): ChannelEventFrame | undefined {
  const lines = block.split(/\r\n|\r|\n/)
  if (!lines.includes("event: channel-event")) return undefined
  const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n")
  if (data === "") return undefined
  const parsed = JSON.parse(data) as Record<string, unknown>
  if (typeof parsed["seq"] !== "number" || !Number.isSafeInteger(parsed["seq"]) || parsed["seq"] <= 0
    || typeof parsed["type"] !== "string" || typeof parsed["channelId"] !== "string" || typeof parsed["at"] !== "number"
    || parsed["payload"] === null || typeof parsed["payload"] !== "object" || Array.isArray(parsed["payload"])) {
    throw new Error("malformed channel event frame")
  }
  return {
    seq: parsed["seq"], type: parsed["type"], channelId: parsed["channelId"], at: parsed["at"],
    payload: parsed["payload"] as Readonly<Record<string, unknown>>,
  }
}

/** Whether a complete SSE block is a valid host `ready` handshake. Ready proves liveness, not delivery progress. */
export function isChannelReadyBlock(block: string): boolean {
  const lines = block.split(/\r\n|\r|\n/)
  if (!lines.some(line => line.startsWith("event:") && line.slice(6).trim() === "ready")) return false
  const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n")
  if (data === "") return false
  try {
    const parsed = JSON.parse(data) as unknown
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false
    const since = (parsed as { readonly since?: unknown }).since
    return typeof since === "number" && Number.isSafeInteger(since) && since >= 0
  } catch { return false }
}

/** Comment-only blocks (host keepalives) prove the connection is still open. */
export function isChannelKeepaliveBlock(block: string): boolean {
  const lines = block.split(/\r\n|\r|\n/).filter(line => line.trim() !== "")
  return lines.length > 0 && lines.every(line => line.startsWith(":"))
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(done, ms)
    function done(): void { clearTimeout(timer); signal.removeEventListener("abort", done); resolve() }
    signal.addEventListener("abort", done, { once: true })
  })
}

/** Consume until aborted. HTTP 401/403 are fatal; disconnects/stream termination retry with exponential backoff from the last received seq. */
export async function runChannelEventStream(options: ChannelEventStreamOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const baseUrl = options.baseUrl.replace(/\/+$/, "")
  const retryBaseMs = options.retryBaseMs ?? 1_000
  const retryMaxMs = options.retryMaxMs ?? 15_000
  let since = options.since ?? 0
  let failures = 0
  while (!options.signal.aborted) {
    options.onState?.("connecting", failures)
    try {
      const response = await fetchImpl(`${baseUrl}/api/v1/agent-channels/events?since=${String(since)}`, {
        headers: options.auth.kind === "pat"
          ? { authorization: `Bearer ${options.auth.token}`, accept: "text/event-stream" }
          : { accept: "text/event-stream" },
        credentials: options.auth.kind === "session" ? "include" : "omit",
        cache: "no-store", signal: options.signal,
      })
      if (!response.ok || response.body === null) {
        const error = new Error(`channel event stream rejected with HTTP ${String(response.status)}`)
        if (response.status === 401 || response.status === 403) { options.onState?.("reconnecting", failures, error); return }
        throw error
      }
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ""
      let live = false
      let healthyTimer: ReturnType<typeof setTimeout> | undefined
      const announceLive = (): void => {
        if (live) return
        live = true
        options.onState?.("live", failures)
      }
      const markHealthy = (): void => {
        const hadFailures = failures > 0
        failures = 0
        if (!live) { live = true; options.onState?.("live", failures) }
        else if (hadFailures) options.onState?.("live", failures)
      }
      // Ready/keepalive and a stream that stays open beyond the retry base prove liveness. Only a validated channel
      // event or sustained connection time clears the failure count, so a ready-only 200 followed by immediate EOF
      // still escalates reconnect delays instead of resetting backoff every second.
      healthyTimer = setTimeout(markHealthy, retryBaseMs + 1)
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          // SSE frames may use CRLF, CR or LF endings; a blank line is any two consecutive line terminators. Scanning the raw
          // buffer keeps a CRLF pair split across chunks intact instead of turning its halves into a false frame boundary.
          let boundary = /(?:\r\n|\r(?!\n)|\n){2}/.exec(buffer)
          while (boundary !== null) {
            const block = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length)
            const frame = parseChannelEventBlock(block)
            if (frame !== undefined) {
              markHealthy()
              if (frame.seq > since) { since = frame.seq; options.onEvent(frame) }
            } else if (isChannelReadyBlock(block) || isChannelKeepaliveBlock(block)) {
              announceLive()
            }
            boundary = /(?:\r\n|\r(?!\n)|\n){2}/.exec(buffer)
          }
        }
      } finally {
        if (healthyTimer !== undefined) clearTimeout(healthyTimer)
      }
      if (options.signal.aborted) break
      failures += 1
      options.onState?.("reconnecting", failures, new Error("channel event stream ended"))
    } catch (error: unknown) {
      if (options.signal.aborted) break
      failures += 1
      options.onState?.("reconnecting", failures, error)
    }
    const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.max(0, failures - 1)))
    await sleep(delay, options.signal)
  }
}
