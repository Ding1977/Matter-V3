/**
 * Matter SSE consumer and cursor buffer for the server part.
 *
 * The OpenCode desktop window cannot hold a streaming HTTP request, so the
 * server part keeps one long-lived connection to `/api/v1/events?since=N`,
 * buffers a bounded number of frames and answers `matterEvents/poll({ since })`
 * with a cursor. Cursors are opaque numbers carrying a generation and a
 * sequence so a server-side reset can be reported once per subscriber.
 *
 * @module @matter/oc-matter/events
 */

import type { MatterConnectionConfig } from "./config.js"
import { MatterCallError, PLUGIN_ERROR_CODES } from "./errors.js"

/** One event frame as the standalone service exposes it. */
export interface EventFrameDto {
  /** Monotonic sequence; 0 on a reset frame. */
  readonly seq: number
  /** Event type, or `reset` when the cursor fell below retention. */
  readonly type: string
  /** Entity family the event is about; empty on a reset frame. */
  readonly entityKind: string
  /** Entity id inside that family; empty on a reset frame. */
  readonly entityId: string
  /** Entity revision, when the event describes one. */
  readonly rev?: number
  /** Actor that caused it. */
  readonly actorId?: string
  /** When it happened. */
  readonly at: number
  /** `{ field: { from, to } }` serialized as JSON, when the event carries field changes. */
  readonly fieldsJson?: string
  /** Entities changed in the same transaction, when the event is a batch. */
  readonly ids?: readonly string[]
  /** Cache keys that only need invalidation. */
  readonly invalidate?: readonly string[]
  /** True when the client must reload from scratch instead of applying deltas. */
  readonly reset?: boolean
}

/** Result of one cursor poll. */
export interface EventPollResult {
  /** Frames with a sequence later than the caller's cursor. */
  readonly events: readonly EventFrameDto[]
  /** Opaque cursor to pass on the next poll. */
  readonly next: number
  /** True when the caller must reload everything; events are omitted. */
  readonly reset: boolean
}

/** Lifecycle of the SSE connection. */
export type EventBridgeState = "idle" | "connecting" | "connected" | "error" | "unauthorized" | "not-configured"

/** Snapshot of the SSE connection. */
export interface EventBridgeStatus {
  readonly state: EventBridgeState
  readonly message?: string
}

/** Options for {@link MatterEventBridge}. */
export interface EventBridgeOptions {
  /** Resolve current configuration on each connection attempt. */
  readonly resolve: () => MatterConnectionConfig
  /** Fetch implementation override. */
  readonly fetchImpl?: typeof fetch
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Maximum frames retained in the ring buffer. Defaults to 512. */
  readonly maxBuffer?: number
}

const GENERATION_BASE = 1_000_000_000
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

/** Encode a generation and sequence as one safe integer cursor. */
export function encodeCursor(generation: number, seq: number): number {
  return generation * GENERATION_BASE + seq
}

/** Decode an opaque cursor into its generation and sequence. */
export function decodeCursor(cursor: number): { readonly generation: number; readonly seq: number } {
  if (!Number.isFinite(cursor) || cursor <= 0) return { generation: 0, seq: 0 }
  const value = Math.floor(cursor)
  const generation = Math.floor(value / GENERATION_BASE)
  const seq = value % GENERATION_BASE
  return { generation, seq }
}

/** Validate one parsed JSON value as an event frame. */
export function parseEventFrame(value: unknown): EventFrameDto | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const frame = value as Record<string, unknown>
  if (typeof frame["seq"] !== "number" || !Number.isFinite(frame["seq"])) return undefined
  if (typeof frame["type"] !== "string") return undefined
  if (typeof frame["entityKind"] !== "string") return undefined
  if (typeof frame["entityId"] !== "string") return undefined
  if (typeof frame["at"] !== "number" || !Number.isFinite(frame["at"])) return undefined
  const result: {
    seq: number
    type: string
    entityKind: string
    entityId: string
    at: number
    rev?: number
    actorId?: string
    fieldsJson?: string
    ids?: readonly string[]
    invalidate?: readonly string[]
    reset?: boolean
  } = {
    seq: frame["seq"],
    type: frame["type"],
    entityKind: frame["entityKind"],
    entityId: frame["entityId"],
    at: frame["at"],
  }
  if (typeof frame["rev"] === "number") result.rev = frame["rev"]
  if (typeof frame["actorId"] === "string") result.actorId = frame["actorId"]
  if (typeof frame["fieldsJson"] === "string") result.fieldsJson = frame["fieldsJson"]
  if (Array.isArray(frame["ids"]) && frame["ids"].every(item => typeof item === "string")) result.ids = frame["ids"] as string[]
  if (Array.isArray(frame["invalidate"]) && frame["invalidate"].every(item => typeof item === "string")) {
    result.invalidate = frame["invalidate"] as string[]
  }
  if (typeof frame["reset"] === "boolean") result.reset = frame["reset"]
  return result
}

/** Parse one SSE block (lines between blank lines) into a frame. */
function parseSseBlock(block: string): EventFrameDto | undefined {
  const dataLines: string[] = []
  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine === "" || rawLine.startsWith(":")) continue
    const colon = rawLine.indexOf(":")
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon)
    if (field !== "data") continue
    let value = colon === -1 ? "" : rawLine.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    dataLines.push(value)
  }
  if (dataLines.length === 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(dataLines.join("\n")) as unknown
  } catch {
    return undefined
  }
  return parseEventFrame(parsed)
}

/** Incremental SSE parser that survives chunk boundaries. */
export class SseParser {
  private buffer = ""

  /** Feed decoded text; return every frame completed by this chunk. */
  push(chunk: string): EventFrameDto[] {
    this.buffer += chunk
    const parts = this.buffer.split(/\r?\n\r?\n/)
    this.buffer = parts.pop() ?? ""
    const frames: EventFrameDto[] = []
    for (const part of parts) {
      const frame = parseSseBlock(part)
      if (frame !== undefined) frames.push(frame)
    }
    return frames
  }
}

/** Server-part SSE consumer with a bounded frame buffer. */
export class MatterEventBridge {
  private generation = 0
  private frames: EventFrameDto[] = []
  private latestSeq = 0
  private reconnectSeq = 0
  private trimmedThrough = 0
  private statusState: EventBridgeStatus = { state: "idle" }
  private running = false
  private stopped = false
  private abort: AbortController | undefined
  private loop: Promise<void> | undefined
  private readonly maxBuffer: number

  constructor(private readonly options: EventBridgeOptions) {
    this.maxBuffer = Math.max(1, options.maxBuffer ?? 512)
  }

  /** Current SSE lifecycle snapshot. */
  status(): EventBridgeStatus {
    return this.statusState
  }

  /** Start one stream connection if configured and not already running. */
  ensureStarted(): void {
    if (this.stopped || this.running) return
    const config = this.options.resolve()
    if (!config.configured || config.baseUrl === undefined || config.token === undefined) {
      this.setStatus({ state: "not-configured", ...(config.problem === undefined ? {} : { message: config.problem }) })
      return
    }
    this.running = true
    const abort = new AbortController()
    this.abort = abort
    this.setStatus({ state: "connecting" })
    this.loop = this.run(config, abort.signal).finally(() => {
      this.running = false
      if (this.abort === abort) this.abort = undefined
    })
  }

  /** Stop the SSE stream and release the connection. */
  async stop(): Promise<void> {
    this.stopped = true
    this.abort?.abort()
    try {
      await this.loop
    } catch {
      // Stopping is best effort; the stream rejection is already classified.
    }
    this.setStatus({ state: "idle" })
  }

  /** Return buffered frames after the caller's opaque cursor. */
  poll(since: number, limit = DEFAULT_LIMIT): EventPollResult {
    this.ensureStarted()
    const bounded = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_LIMIT))
    const cursor = decodeCursor(since)
    if (cursor.generation < this.generation) {
      return { events: [], next: encodeCursor(this.generation, this.latestSeq), reset: true }
    }
    if (cursor.generation > this.generation) {
      return { events: [], next: 0, reset: true }
    }
    if (cursor.seq < this.trimmedThrough) {
      return { events: [], next: encodeCursor(this.generation, this.latestSeq), reset: true }
    }
    if (cursor.seq > this.latestSeq && (this.running || this.frames.length > 0)) {
      return { events: [], next: encodeCursor(this.generation, this.latestSeq), reset: true }
    }
    const events = this.frames.filter(frame => frame.seq > cursor.seq).slice(0, bounded)
    const last = events[events.length - 1]
    const nextSeq = last === undefined ? cursor.seq : last.seq
    return { events, next: encodeCursor(this.generation, nextSeq), reset: false }
  }

  /** Connect once and stream frames until the connection ends or is aborted. */
  private async run(config: MatterConnectionConfig, signal: AbortSignal): Promise<void> {
    try {
      if (config.baseUrl === undefined || config.token === undefined) return
      const fetchImpl = this.options.fetchImpl ?? globalThis.fetch
      const since = this.reconnectSeq
      const response = await fetchImpl(`${config.baseUrl}/api/v1/events?since=${String(since)}`, {
        headers: { authorization: `Bearer ${config.token}`, accept: "text/event-stream" },
        signal,
      })
      if (response.status === 401) {
        throw new MatterCallError(PLUGIN_ERROR_CODES.unauthorized, "Matter event stream rejected the personal token")
      }
      if (!response.ok) {
        throw new MatterCallError(PLUGIN_ERROR_CODES.unreachable, `Matter event stream failed: HTTP ${String(response.status)}`)
      }
      if (response.body === null) {
        throw new MatterCallError(PLUGIN_ERROR_CODES.unreachable, "Matter event stream has no body")
      }
      if (signal.aborted || this.stopped) return
      this.setStatus({ state: "connected" })
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      const parser = new SseParser()
      const cancelReader = (): void => {
        void reader.cancel().catch(() => undefined)
      }
      signal.addEventListener("abort", cancelReader, { once: true })
      try {
        while (!signal.aborted && !this.stopped) {
          const chunk = await reader.read()
          if (chunk.done) break
          const text = decoder.decode(chunk.value, { stream: true })
          for (const frame of parser.push(text)) this.accept(frame)
        }
      } finally {
        signal.removeEventListener("abort", cancelReader)
        try {
          await reader.cancel()
        } catch {
          // Cancelling a finished stream is harmless.
        }
      }
      if (!signal.aborted && !this.stopped) {
        this.setStatus({ state: "error", message: "Matter event stream ended unexpectedly" })
      }
    } catch (error) {
      if (signal.aborted || this.stopped) return
      if (error instanceof MatterCallError && error.code === PLUGIN_ERROR_CODES.unauthorized) {
        this.setStatus({ state: "unauthorized", message: error.message })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      this.setStatus({ state: "error", message })
    }
  }

  /** Apply one valid wire frame to the buffer. */
  private accept(frame: EventFrameDto): void {
    if (frame.reset === true || frame.type === "reset") {
      this.generation += 1
      this.frames = []
      this.latestSeq = 0
      this.trimmedThrough = 0
      return
    }
    this.frames.push(frame)
    if (this.frames.length > this.maxBuffer) {
      const removed = this.frames.splice(0, this.frames.length - this.maxBuffer)
      for (const dropped of removed) {
        if (dropped.seq > this.trimmedThrough) this.trimmedThrough = dropped.seq
      }
    }
    this.latestSeq = frame.seq
    this.reconnectSeq = frame.seq
  }

  private setStatus(status: EventBridgeStatus): void {
    this.statusState = status
  }
}
