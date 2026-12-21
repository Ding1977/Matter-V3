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
  const lines = block.split("\n").map(line => line.endsWith("\r") ? line.slice(0, -1) : line)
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
      failures = 0
      options.onState?.("live", failures)
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ""
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf("\n\n")
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
          const frame = parseChannelEventBlock(block)
          if (frame !== undefined && frame.seq > since) { since = frame.seq; options.onEvent(frame) }
          boundary = buffer.indexOf("\n\n")
        }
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
