/** Pure bounded exponential-backoff/jitter policy shared by the channel domain and webhook dispatcher. */

/** Default upper bound on exponential recovery-probe delay after failures (one hour). */
export const WEBHOOK_PROBE_MAX_INTERVAL_MS = 3_600_000
/** Default symmetric jitter percentage around nominal exponential probe delay (0..100). */
export const WEBHOOK_PROBE_JITTER_PERCENT = 20
/** Maximum retained non-secret webhook operational alerts per channel; oldest rows are pruned on insert. */
export const WEBHOOK_ALERT_HISTORY_LIMIT = 200

export interface WebhookProbeBackoffPolicy {
  /** Base interval; zero disables automatic probing and backoff scheduling. */
  readonly baseMs: number
  /** Inclusive maximum delay after jitter. */
  readonly capMs: number
  /** Symmetric jitter percentage 0..100 around the nominal delay. */
  readonly jitterPercent: number
}

export interface WebhookProbeFailureSchedule {
  readonly probeFailures: number
  readonly nominalDelayMs: number
  /** Signed actual jitter offset after lower/upper bound clipping. */
  readonly jitterMs: number
  readonly delayMs: number
  readonly capped: boolean
  readonly nextProbeAt?: number
}

/** Read policy defensively (a malformed legacy policy cannot trigger unbounded scheduling). */
export function webhookProbeBackoffPolicy(policyJson: string | undefined): WebhookProbeBackoffPolicy {
  let baseMs = 0
  let explicitCap: number | undefined
  let jitterPercent = WEBHOOK_PROBE_JITTER_PERCENT
  if (policyJson !== undefined) {
    try {
      const raw = JSON.parse(policyJson) as Record<string, unknown>
      if (typeof raw["webhookProbeIntervalMs"] === "number" && Number.isSafeInteger(raw["webhookProbeIntervalMs"]) && raw["webhookProbeIntervalMs"] > 0) baseMs = raw["webhookProbeIntervalMs"] as number
      if (typeof raw["webhookProbeMaxIntervalMs"] === "number" && Number.isSafeInteger(raw["webhookProbeMaxIntervalMs"]) && raw["webhookProbeMaxIntervalMs"] > 0) explicitCap = raw["webhookProbeMaxIntervalMs"] as number
      if (typeof raw["webhookProbeJitterPercent"] === "number" && Number.isSafeInteger(raw["webhookProbeJitterPercent"]) && raw["webhookProbeJitterPercent"] >= 0 && raw["webhookProbeJitterPercent"] <= 100) jitterPercent = raw["webhookProbeJitterPercent"] as number
    } catch { /* defaults below fail closed to probing disabled */ }
  }
  const capMs = explicitCap !== undefined && explicitCap >= baseMs ? explicitCap : Math.max(baseMs, WEBHOOK_PROBE_MAX_INTERVAL_MS)
  return { baseMs, capMs, jitterPercent }
}

/**
 * Delay after the Nth failed probe (1-based): nominal = min(cap, base * 2^(N-1)).
 * Symmetric jitter is uniform in [-range,+range], range=floor(nominal*jitterPercent/100),
 * then clipped to [0, cap]. The injected random is expected in [0,1); malformed values fall back to 0.5.
 */
export function nextWebhookProbeFailureSchedule(policy: WebhookProbeBackoffPolicy, failedProbeCount: number, time: number, random: number): WebhookProbeFailureSchedule {
  if (!Number.isSafeInteger(failedProbeCount) || failedProbeCount < 1) throw new Error("failedProbeCount must be a positive integer")
  if (policy.baseMs <= 0) return { probeFailures: failedProbeCount, nominalDelayMs: 0, jitterMs: 0, delayMs: 0, capped: false }
  const exponent = Math.min(failedProbeCount - 1, 52)
  const uncapped = policy.baseMs * (2 ** exponent)
  const capped = !Number.isFinite(uncapped) || uncapped >= policy.capMs
  const nominal = capped ? policy.capMs : uncapped
  const range = Math.floor(nominal * policy.jitterPercent / 100)
  const randomValue = Number.isFinite(random) ? Math.min(Math.max(random, 0), 0.9999999999999999) : 0.5
  const offset = Math.floor(randomValue * (2 * range + 1)) - range
  const delay = Math.max(0, Math.min(policy.capMs, nominal + offset))
  return { probeFailures: failedProbeCount, nominalDelayMs: nominal, jitterMs: delay - nominal, delayMs: delay, capped, nextProbeAt: time + delay }
}
