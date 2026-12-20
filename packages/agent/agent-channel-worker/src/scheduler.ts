/** Periodic lease-expiry recovery and retry release for Agent Channel workers. */

import type { AgentChannelService } from "@matter/agent-channel"
import type { ChannelHandoffRecord } from "@matter/storage"

type SchedulerClient = Pick<AgentChannelService, "recoverExpired" | "releaseDue">
type Awaitable<T> = T | Promise<T>

export interface ChannelSchedulerOptions {
  readonly client: SchedulerClient
  /** Interval between maintenance passes while run() is active. */
  readonly intervalMs: number
  readonly onError?: (error: unknown) => void
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })
}

/** One maintenance loop; correctness remains in the transactional domain methods. */
export class ChannelScheduler {
  constructor(private readonly options: ChannelSchedulerOptions) {}

  /** Recover expired leases, then make any due retry_wait handoffs claimable. */
  async tick(time?: number): Promise<{ readonly recovered: readonly ChannelHandoffRecord[]; readonly released: readonly ChannelHandoffRecord[] }> {
    const recovered = await this.options.client.recoverExpired(time)
    const released = await this.options.client.releaseDue(time)
    return { recovered, released }
  }

  /** Run maintenance repeatedly until the process signal aborts. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try { await this.tick() } catch (error: unknown) { this.options.onError?.(error) }
      if (!signal.aborted) await sleep(this.options.intervalMs, signal)
    }
  }
}

export function createChannelScheduler(options: ChannelSchedulerOptions): ChannelScheduler {
  return new ChannelScheduler(options)
}
