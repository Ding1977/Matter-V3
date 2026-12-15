/**
 * The sync loop: one timer driving outbound and inbound in order.
 *
 * The cursor between runs lives in memory, which is correct for a long-lived host
 * process. A restart starts outbound from the beginning of the outbox, where the
 * projection hash makes every unchanged issue a no-op — so restart is cheap, not
 * a full re-push.
 *
 * Runs never overlap: a tick that takes longer than the interval is simply not
 * re-entered while it is in flight.
 *
 * @module @matter/sync-github/loop
 */

import type { GitHubClient } from "./client.ts"
import { pollInbound, syncOutbound, type GitHubSyncOptions, type InboundReport, type OutboundReport } from "./sync.ts"

/** Options for one loop instance. */
export interface SyncLoopOptions extends GitHubSyncOptions {
  /** Milliseconds between ticks; defaults to five minutes. */
  readonly pollIntervalMs?: number
}

/** One tick's outcome. */
export interface SyncTick {
  readonly outbound: OutboundReport
  readonly inbound: InboundReport
}

/** Handle over a running loop. */
export interface SyncLoop {
  /** Run outbound then inbound once. */
  runOnce(): Promise<SyncTick>
  /** Begin ticking; idempotent. */
  start(): void
  /** Stop ticking. */
  stop(): void
}

/** Default poll interval: five minutes, the note's "5–10 minute incremental" cadence. */
export const DEFAULT_POLL_INTERVAL_MS = 5 * 60 * 1000

/**
 * Create a loop over one database, repository and client.
 * @param options - sync options plus the poll interval.
 * @returns the loop handle.
 */
export function createSyncLoop(options: SyncLoopOptions): SyncLoop {
  const intervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  let outboundCursor = 0
  let inboundSince: string | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let running = false

  const tick = async (): Promise<SyncTick> => {
    const outbound = await syncOutbound(options, { since: outboundCursor })
    outboundCursor = outbound.next
    const inbound = await pollInbound(options, inboundSince === undefined ? {} : { since: inboundSince })
    // The watermark is the newest remote timestamp actually seen; using the local
    // clock instead could skip an issue updated while the listing was in flight.
    if (inbound.watermark !== undefined) inboundSince = inbound.watermark
    return { outbound, inbound }
  }

  return {
    async runOnce() {
      if (running) throw new Error("sync loop is already running")
      running = true
      try {
        return await tick()
      } finally {
        running = false
      }
    },
    start() {
      if (timer !== undefined) return
      const fire = (): void => {
        if (running) return
        running = true
        void tick().finally(() => { running = false })
      }
      fire()
      timer = setInterval(fire, intervalMs)
      // A host must be able to exit without waiting for the timer.
      if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref()
    },
    stop() {
      if (timer === undefined) return
      clearInterval(timer)
      timer = undefined
    },
  }
}

/** Re-export client type for host wiring. */
export type { GitHubClient }
