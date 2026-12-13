/**
 * Project one durable Session settlement into a ledger usage row.
 *
 * The Session log owns the official usage sample; the product ledger only
 * writes it down. Keeping this projection pure makes the route attribution
 * (`requestHeader`) and the time bucket testable without a Session store.
 *
 * @module @matter/llm-controller/usage-capture
 */

import type { UsageInput } from "@matter/llm-accounting"

/** Minimal Session surface used by the usage recorder. */
export interface SessionUsageLike {
  /** Latest folded request header for this Session. */
  requestHeader(): { readonly config: { readonly provider?: string; readonly model?: string } } | undefined
}

/** One durable Session event as observed by the usage recorder. */
export interface SessionUsageEventLike {
  /** Event type; only `assistant/message` carries a committed usage sample. */
  readonly type: string
  /** Commit time in epoch milliseconds. */
  readonly time: number
  /** Event payload. */
  readonly data: {
    /** Provider-reported token usage for the committed assistant message. */
    readonly usage?: {
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly cacheReadTokens?: number
      readonly cacheWriteTokens?: number
    }
  }
}

/**
 * Read one committed assistant settlement as a ledger usage input.
 * @param session - Session whose request header supplies route attribution.
 * @param event - durable event appended to that Session.
 * @returns the usage row, or undefined when the event carries no usable sample.
 */
export function usageInputOf(
  session: SessionUsageLike,
  event: SessionUsageEventLike,
): UsageInput | undefined {
  if (event.type !== "assistant/message" || event.data.usage === undefined) return undefined
  const header = session.requestHeader()
  const provider = header?.config.provider
  const model = header?.config.model
  if (provider === undefined || model === undefined) return undefined
  const usage = event.data.usage
  const metered = {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    cacheRead: usage.cacheReadTokens ?? 0,
    cacheWrite: usage.cacheWriteTokens ?? 0,
    requests: 1,
  }
  if (metered.input === 0 && metered.output === 0 && metered.cacheRead === 0 && metered.cacheWrite === 0) {
    return undefined
  }
  return {
    provider,
    model,
    hour: new Date(event.time).toISOString().slice(0, 13),
    attribution: "end",
    unit: "token",
    metered,
    source: "token-meter",
  }
}
