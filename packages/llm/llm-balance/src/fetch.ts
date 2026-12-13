/**
 * Fetch and refresh helpers. A failed provider never blocks the others; the
 * caller keeps its last good rows and marks them stale.
 *
 * @module @matter/llm-balance/fetch
 */

import type {
  BalanceAdapter,
  BalanceDeps,
  BalanceErrorKind,
  BalanceFetchResult,
} from "./types.ts"

const FAST_INTERVAL_MS = 10 * 60_000
const SLOW_INTERVAL_MS = 60 * 60_000

/** Map an HTTP status to a graded failure. */
function statusKind(status: number): BalanceErrorKind {
  if (status === 401) return "auth"
  if (status === 402) return "quota"
  return "upstream-changed"
}

/** Readable message for an unknown failure. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Fetch one adapter's balance. */
export async function fetchBalance(adapter: BalanceAdapter, deps: BalanceDeps): Promise<BalanceFetchResult> {
  let apiKey: string | undefined
  try {
    apiKey = adapter.credentialRef === undefined ? undefined : await deps.credential.resolve(adapter.credentialRef)
  } catch {
    return { ok: false, provider: adapter.provider, errorKind: "auth", message: "credential resolver failed" }
  }
  if (adapter.credentialRef !== undefined && apiKey === undefined) {
    return { ok: false, provider: adapter.provider, errorKind: "auth", message: `missing ${adapter.credentialRef}` }
  }
  let response: Response
  try {
    response = await deps.fetch(adapter.url, {
      headers: adapter.headers(apiKey),
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    })
  } catch (error) {
    return { ok: false, provider: adapter.provider, errorKind: "network", message: messageOf(error) }
  }
  if (!response.ok) {
    return {
      ok: false,
      provider: adapter.provider,
      errorKind: statusKind(response.status),
      message: `${adapter.url} answered ${String(response.status)}`,
    }
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    return { ok: false, provider: adapter.provider, errorKind: "upstream-changed", message: messageOf(error) }
  }
  try {
    const windows = adapter.parse(payload)
    return { ok: true, provider: adapter.provider, windows, fetchedAt: deps.now().toISOString() }
  } catch (error) {
    return { ok: false, provider: adapter.provider, errorKind: "upstream-changed", message: messageOf(error) }
  }
}

/** Refresh every adapter; one failure does not block the others. */
export async function refreshAllBalances(
  adapters: readonly BalanceAdapter[],
  deps: BalanceDeps,
): Promise<readonly BalanceFetchResult[]> {
  return Promise.all(adapters.map((adapter) => fetchBalance(adapter, deps)))
}

/** Refresh tier for a provider. */
export function tierOf(provider: string, fastProviders: readonly string[]): "fast" | "slow" {
  return fastProviders.includes(provider) ? "fast" : "slow"
}

/** Next refresh instant for one row. */
export function nextRefreshAt(
  fetchedAt: string | undefined,
  tier: "fast" | "slow",
  now: Date,
): Date {
  const interval = tier === "fast" ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS
  if (fetchedAt === undefined) return new Date(now.getTime())
  const last = Date.parse(fetchedAt)
  if (!Number.isFinite(last)) return new Date(now.getTime())
  return new Date(Math.max(now.getTime(), last + interval))
}

/** Providers due for a refresh. */
export function dueProviders(
  rows: readonly { readonly provider: string; readonly fetchedAt: string }[],
  options: { readonly fastProviders: readonly string[]; readonly now: Date },
): readonly string[] {
  const lastByProvider = new Map(rows.map((row) => [row.provider, row.fetchedAt]))
  const providers = new Set([...lastByProvider.keys(), ...options.fastProviders])
  return [...providers].filter((provider) => {
    const tier = tierOf(provider, options.fastProviders)
    return nextRefreshAt(lastByProvider.get(provider), tier, options.now).getTime() <= options.now.getTime()
  })
}
