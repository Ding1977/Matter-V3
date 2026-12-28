/**
 * Matter event consumer: long-lived SSE follow with 1s→30s reconnect backoff,
 * `matter_watch/poll` or timed full-reread fallback, cursor persistence in the
 * domain global `matterEventsCursor`, reset handling, and clean abort on stop.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { MatterClientError, type MatterClient, type MatterEventFrame } from './matter-client.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'

/** Sink implemented by BotMatter for filtered event handling and reconciliation. */
export interface MatterEventSink {
  processFrame(client: MatterClient, frame: MatterEventFrame): Promise<void>
  resetProjection(client: MatterClient): Promise<void>
  recoverBindings(client: MatterClient): Promise<void>
  markBindingsStale(stale: boolean): Promise<void>
  retryPendingIntents?(): Promise<unknown>
}

/** Timer hooks for deterministic tests. */
export interface MatterEventTimers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const DEFAULT_TIMERS: MatterEventTimers = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms)
    if (typeof (handle as { unref?: () => void } | undefined)?.unref === 'function') {
      ;(handle as { unref(): void }).unref()
    }
    return handle
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

/** Base reconnect delays from 1s capped at 30s. */
export const MATTER_RECONNECT_BASE_MS = 1000
/** Cap for SSE reconnect delays. */
export const MATTER_RECONNECT_MAX_MS = 30_000
/** Symmetric reconnect jitter ratio. */
export const MATTER_RECONNECT_JITTER_RATIO = 0.2
/** Consecutive `matter/not-ready` attempts tolerated before the consumer disables itself. */
export const NOT_READY_MAX_ATTEMPTS = 2
/** Short backoff step (ms) for the startup credential race (200ms → 400ms). */
export const NOT_READY_BACKOFF_BASE_MS = 200

/**
 * Compute one reconnect delay: 1s → 2s → 4s → 8s → 16s → 30s cap with ±20% jitter.
 * `attempt` 0 is the first retry (1s).
 */
export function matterReconnectDelayMs(
  attempt: number,
  options: { readonly rng?: () => number; readonly baseMs?: number; readonly maxMs?: number; readonly jitterRatio?: number } = {},
): number {
  const base = Math.max(1, options.baseMs ?? MATTER_RECONNECT_BASE_MS)
  const max = Math.max(base, options.maxMs ?? MATTER_RECONNECT_MAX_MS)
  const raw = base * 2 ** Math.max(0, Math.trunc(attempt))
  const capped = Math.min(max, raw)
  const ratio = Math.max(0, Math.min(1, options.jitterRatio ?? MATTER_RECONNECT_JITTER_RATIO))
  const rng = options.rng ?? Math.random
  const sample = rng()
  const normalized = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5
  const factor = 1 + ratio * (normalized * 2 - 1)
  return Math.max(0, Math.round(capped * factor))
}

export type MatterEventConsumerMode = 'idle' | 'sse' | 'poll' | 'reread' | 'disabled'

/** Dependencies for one event consumer. */
export interface MatterEventConsumerDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly sink: MatterEventSink
  readonly getClient: () => Promise<MatterClient>
  readonly logger?: BotsLogger
  readonly metrics?: BotsMetrics
  readonly rng?: () => number
  readonly reconnectBaseMs?: number
  readonly reconnectMaxMs?: number
  readonly timers?: MatterEventTimers
}

/**
 * Runs the SSE loop until stopped; after an unsupported SSE endpoint it falls
 * back to `matter_watch/poll`, then to timed full rereads at `pollFallbackMs`.
 */
export class MatterEventConsumer {
  private readonly logger?: BotsLogger
  private readonly timers: MatterEventTimers
  private readonly rng: () => number
  private stopped = false
  private started = false
  private loopPromise: Promise<void> | undefined
  private abort: AbortController | undefined
  private sleepHandle: unknown
  private sleepResolve: (() => void) | undefined
  private cursorValue = 0
  private stale = false
  private fallbackMode: 'auto' | 'poll' | 'reread' = 'auto'
  private modeValue: MatterEventConsumerMode = 'idle'
  /** Consecutive `matter/not-ready` client failures before the consumer gives up (startup credential race). */
  private notReadyAttempts = 0

  /**
   * @param ctx - owning Cordis context for effect cleanup.
   * @param deps - domain, config, sink, client provider, timers and telemetry.
   */
  constructor(private readonly ctx: Context, private readonly deps: MatterEventConsumerDeps) {
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.timers = deps.timers ?? DEFAULT_TIMERS
    this.rng = deps.rng ?? Math.random
  }

  /** Current fallback/connection mode (diagnostics and tests). */
  get mode(): MatterEventConsumerMode {
    return this.modeValue
  }

  /** Whether the consumer currently believes bound projections are stale. */
  get isStale(): boolean {
    return this.stale
  }

  /** Last persisted or in-flight cursor. */
  get cursor(): number {
    return this.cursorValue
  }

  /** Start the background loop once and register cleanup on the plugin effect. */
  start(): void {
    if (this.started || this.stopped) return
    this.started = true
    this.modeValue = 'sse'
    this.abort = new AbortController()
    this.loopPromise = this.loop().catch((error: unknown) => {
      this.log('warn', 'loop-crashed', { code: errorCodeOf(error) })
    })
    if (typeof this.ctx.effect === 'function') {
      this.ctx.effect(() => () => {
        this.stop()
        return this.loopPromise ?? Promise.resolve()
      }, 'dsh-bots: matter event loop')
    }
  }

  /** Stop the loop, abort the SSE fetch, clear sleeps, and wait for settlement. */
  stop(): void {
    this.stopped = true
    this.modeValue = 'idle'
    this.abort?.abort()
    this.clearSleep()
    this.loopPromise = this.loopPromise ?? undefined
  }

  /** Wait for the loop to finish after `stop()`. */
  async whenIdle(): Promise<void> {
    await this.loopPromise
  }

  private async loop(): Promise<void> {
    const signal = this.abort?.signal ?? new AbortController().signal
    await this.deps.ready.catch(() => undefined)
    try {
      const domain = await this.deps.ready
      this.cursorValue = domain.global.get().matterEventsCursor
    } catch {
      // Domain readiness is retried by persist/lookup; start from cursor 0.
      this.cursorValue = 0
    }
    await this.deps.sink.retryPendingIntents?.().catch((error: unknown) => {
      this.log('warn', 'retry-intents-failed', { code: errorCodeOf(error) })
    })
    let attempt = 0
    while (!this.stopped && !signal.aborted) {
      let client: MatterClient
      try {
        client = await this.deps.getClient()
      } catch (error) {
        if (await this.retryNotReady(error)) continue
        if (await this.handleFatal(error)) return
        this.log('warn', 'client-unavailable', { code: errorCodeOf(error) })
        await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
        attempt += 1
        continue
      }
      if (this.stale) {
        try {
          await this.deps.sink.recoverBindings(client)
          this.stale = false
          attempt = 0
          this.log('info', 'bindings-recovered', {})
        } catch (error) {
          if (await this.handleFatal(error)) return
          await this.markStale()
          await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
          attempt += 1
          continue
        }
      }
      if (this.fallbackMode === 'auto') {
        this.modeValue = 'sse'
        let consumed = 0
        try {
          consumed = await this.consumeSse(client, signal)
        } catch (error) {
          if (this.stopped || signal.aborted) return
          if (await this.retryNotReady(error)) continue
          if (await this.handleFatal(error)) return
          if (isSseUnsupported(error)) {
            this.fallbackMode = 'poll'
            this.modeValue = 'poll'
            this.deps.metrics?.increment('matter_poll_fallback')
            this.log('warn', 'sse-unsupported-fallback-poll', { code: errorCodeOf(error) })
            attempt = 0
            continue
          }
          await this.markStale()
          this.deps.metrics?.increment('matter_sse_reconnects')
          this.log('warn', 'sse-reconnect', { code: errorCodeOf(error) })
          await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
          attempt += 1
          continue
        }
        if (this.stopped || signal.aborted) return
        // Stream ended without an error: treat as a dropped connection and retry from the cursor.
        await this.markStale()
        if (consumed > 0) attempt = 0
        this.deps.metrics?.increment('matter_sse_reconnects')
        this.log('warn', 'sse-closed-reconnect', {});
        await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
        attempt += 1
        continue
      }
      if (this.fallbackMode === 'poll') {
        this.modeValue = 'poll'
        try {
          await this.consumePolling(client, signal)
        } catch (error) {
          if (this.stopped || signal.aborted) return
          if (await this.handleFatal(error)) return
          if (isPollFallbackToReread(error)) {
            this.fallbackMode = 'reread'
            this.modeValue = 'reread'
            this.log('warn', 'poll-unsupported-fallback-reread', { code: errorCodeOf(error) })
            continue
          }
          await this.markStale()
          await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
          attempt += 1
          continue
        }
        if (this.stopped || signal.aborted) return
        if (this.fallbackMode !== 'poll') continue
        return
      }
      this.modeValue = 'reread'
      try {
        await this.consumeReread(client, signal)
      } catch (error) {
        if (this.stopped || signal.aborted) return
        if (await this.handleFatal(error)) return
        await this.markStale()
        await this.sleep(matterReconnectDelayMs(attempt, this.reconnectOptions()))
        attempt += 1
        continue
      }
      return
    }
  }

  private reconnectOptions(): { readonly rng: () => number; readonly baseMs?: number; readonly maxMs?: number } {
    return {
      rng: this.rng,
      ...(this.deps.reconnectBaseMs === undefined ? {} : { baseMs: this.deps.reconnectBaseMs }),
      ...(this.deps.reconnectMaxMs === undefined ? {} : { maxMs: this.deps.reconnectMaxMs }),
    }
  }

  private async consumeSse(client: MatterClient, signal: AbortSignal): Promise<number> {
    let consumed = 0
    for await (const frame of client.followEvents({
      since: this.cursorValue,
      signal,
      onOpen: () => {
        if (this.stale) {
          // Recovery happens at loop top on the next iteration; opening the stream
          // itself does not clear stale until bound issues are re-read.
        }
      },
    })) {
      if (this.stopped || signal.aborted) break
      await this.handleFrame(client, frame)
      consumed += 1
    }
    return consumed
  }

  private async handleFrame(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    this.notReadyAttempts = 0
    if (frame.reset === true || frame.type === 'reset') {
      await this.handleReset(client)
      return
    }
    if (frame.seq > 0 && frame.seq <= this.cursorValue) return
    await this.deps.sink.processFrame(client, frame)
    if (frame.seq > this.cursorValue) {
      await this.persistCursor(frame.seq)
    }
  }

  private async handleReset(client: MatterClient): Promise<void> {
    await this.markStale()
    this.cursorValue = 0
    await this.deps.sink.resetProjection(client)
    await this.persistCursor(0)
    this.stale = false
    this.deps.metrics?.increment('matter_resets')
    this.log('info', 'reset-complete', {})
  }

  private async consumePolling(client: MatterClient, signal: AbortSignal): Promise<void> {
    if (typeof client.pollEvents !== 'function') {
      this.fallbackMode = 'reread'
      this.modeValue = 'reread'
      return
    }
    const pollFallbackMs = Math.max(1, this.deps.config.matter.pollFallbackMs)
    while (!this.stopped && !signal.aborted) {
      const result = await client.pollEvents({ since: this.cursorValue })
      if (result.reset) {
        await this.handleReset(client)
        continue
      }
      let processedAny = false
      for (const frame of result.frames) {
        if (this.stopped || signal.aborted) return
        await this.handleFrame(client, frame)
        processedAny = true
      }
      if (result.next > this.cursorValue) {
        await this.persistCursor(result.next)
      }
      if (!processedAny) {
        await this.sleep(pollFallbackMs)
      }
    }
  }

  private async consumeReread(client: MatterClient, signal: AbortSignal): Promise<void> {
    const pollFallbackMs = Math.max(1, this.deps.config.matter.pollFallbackMs)
    while (!this.stopped && !signal.aborted) {
      await this.deps.sink.recoverBindings(client)
      this.stale = false
      await this.sleep(pollFallbackMs)
    }
  }

  private async markStale(): Promise<void> {
    if (!this.stale) {
      this.stale = true
      try {
        await this.deps.sink.markBindingsStale(true)
      } catch (error) {
        this.log('warn', 'mark-stale-failed', { code: errorCodeOf(error) })
      }
    }
  }

  private async persistCursor(cursor: number): Promise<void> {
    await this.deps.ready
    await this.deps.queue.run(async () => {
      const domain = await this.deps.ready
      const global = domain.global.get()
      if (global.matterEventsCursor === cursor) return
      await domain.global.set({ ...global, matterEventsCursor: cursor })
    })
    this.cursorValue = cursor
  }

  /**
   * Right after plugin apply the credentials service may still be initializing,
   * so a `matter/not-ready` client failure retries with a short backoff before
   * the consumer treats a missing credential as fatal (mode `disabled`).
   * @returns true when the caller should continue the loop after the backoff.
   */
  private async retryNotReady(error: unknown): Promise<boolean> {
    if (!(error instanceof MatterClientError) || error.code !== 'matter/not-ready') return false
    this.notReadyAttempts += 1
    if (this.notReadyAttempts > NOT_READY_MAX_ATTEMPTS) return false
    this.log('warn', 'client-unavailable', { code: 'matter/not-ready' })
    const delay = Math.min(500, NOT_READY_BACKOFF_BASE_MS * 2 ** (this.notReadyAttempts - 1))
    await this.sleep(delay)
    return true
  }

  private async handleFatal(error: unknown): Promise<boolean> {
    if (error instanceof MatterClientError && error.code === 'matter/not-ready') {
      this.modeValue = 'disabled'
      this.log('warn', 'events-disabled', { code: 'credential-missing' })
      return true
    }
    if (error instanceof RemoteError && error.code === BOT_ERROR_CODES.notReady) {
      this.modeValue = 'disabled'
      this.log('warn', 'events-disabled', { code: 'matter-not-ready' })
      return true
    }
    if (error instanceof MatterClientError && (error.code === 'matter/unauthorized' || error.code === 'matter/forbidden')) {
      this.modeValue = 'disabled'
      await this.markStale()
      this.log('warn', 'events-disabled', { code: error.code })
      return true
    }
    return false
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped || this.abort?.signal.aborted === true) return Promise.resolve()
    return new Promise((resolve) => {
      if (this.sleepResolve !== undefined) {
        // Only one sleep is active; resolve the previous waiter before replacing it.
        this.clearSleep()
      }
      const done = (): void => {
        if (this.sleepResolve === done) this.sleepResolve = undefined
        const handle = this.sleepHandle
        this.sleepHandle = undefined
        if (handle !== undefined) this.timers.clearTimeout(handle)
        resolve()
      }
      this.sleepResolve = done
      this.sleepHandle = this.timers.setTimeout(done, ms)
      this.abort?.signal.addEventListener('abort', done, { once: true })
    })
  }

  private clearSleep(): void {
    const resolve = this.sleepResolve
    this.sleepResolve = undefined
    const handle = this.sleepHandle
    this.sleepHandle = undefined
    if (handle !== undefined) this.timers.clearTimeout(handle)
    resolve?.()
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const parts = [`dsh-bots matter events ${event}`]
    for (const key of ['code', 'cursor', 'durationMs']) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${String(value)}`)
    }
    const text = parts.join(' ')
    const logger = this.logger
    if (logger === undefined) return
    try {
      if (level === 'warn') logger.warn?.(text)
      else if (level === 'info') logger.info?.(text)
      else logger.debug?.(text)
    } catch {
      // Logging must not break event consumption.
    }
  }
}

function isSseUnsupported(error: unknown): boolean {
  return error instanceof MatterClientError && error.code === 'matter/unsupported'
}

function isPollFallbackToReread(error: unknown): boolean {
  if (!(error instanceof MatterClientError)) return false
  return error.code === 'matter/unsupported' || error.code === 'matter/invalid'
    || error.code === 'matter/tool' || error.code === 'matter/not-found'
}

function errorCodeOf(error: unknown): string {
  if (error instanceof MatterClientError) return error.code
  if (error instanceof RemoteError) return error.code
  if (error instanceof Error) {
    const code = (error as unknown as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return 'unknown'
}
