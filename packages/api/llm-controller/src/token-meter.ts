/**
 * Read-only bridge from the official token meter to product surfaces.
 *
 * Billing keeps the provider-reported `TokenUsage` attached to the request.
 * Context pressure is a session fact owned by `dsh-token-meter`; this bridge
 * lets a product surface ask for it without duplicating the replay fold.
 *
 * @module @matter/llm-controller/token-meter
 */

/** One session identity the meter can measure. */
export interface TokenMeterSession {
  /** Durable session id. */
  readonly id: string
}

/** One live agent whose session the meter can measure. */
export interface TokenMeterAgent {
  /** Session owned by the agent. */
  readonly session: TokenMeterSession
}

/** Agent lookup used to resolve one session id. */
export interface TokenMeterAgents {
  /** Return the live agent for a session, when it is resident. */
  get(sessionId: string): TokenMeterAgent | undefined
}

/** Subset of `ctx.tokenMeter` this bridge consumes. */
export interface TokenMeterLike {
  /** Latest provider-reported pressure and context capacity. */
  contextPressure(session: TokenMeterSession): {
    readonly pressureTokens?: number
    readonly contextWindow?: number
  }
  /** Replay-aware total and surface measurement. */
  measure(session: TokenMeterSession): {
    readonly totalTokens: number
    readonly surfaceTokens: number
  }
}

/** JSON-safe pressure snapshot for one session. */
export interface TokenPressure {
  /** Session measured. */
  readonly sessionId: string
  /** Latest prompt-side pressure, when the session has provider usage. */
  readonly pressureTokens?: number
  /** Context capacity of the routed model, when known. */
  readonly contextWindow?: number
  /** Total request-and-response pressure. */
  readonly totalTokens: number
  /** Route-priced surface total. */
  readonly surfaceTokens: number
}

/**
 * Resolve one session and read the official token meter.
 * @param meter - token meter service.
 * @param agents - live agent lookup.
 * @param sessionId - session to measure.
 * @returns the pressure snapshot, or undefined when the session is not resident.
 */
export function tokenPressureOf(
  meter: TokenMeterLike,
  agents: TokenMeterAgents | undefined,
  sessionId: string,
): TokenPressure | undefined {
  const agent = agents?.get(sessionId)
  if (agent === undefined) return undefined
  const pressure = meter.contextPressure(agent.session)
  const measurement = meter.measure(agent.session)
  return {
    sessionId,
    ...(pressure.pressureTokens === undefined ? {} : { pressureTokens: pressure.pressureTokens }),
    ...(pressure.contextWindow === undefined ? {} : { contextWindow: pressure.contextWindow }),
    totalTokens: measurement.totalTokens,
    surfaceTokens: measurement.surfaceTokens,
  }
}
