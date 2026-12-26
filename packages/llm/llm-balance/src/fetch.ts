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
  BalanceWindow,
} from "./types.ts"

const FAST_INTERVAL_MS = 10 * 60_000
const SLOW_INTERVAL_MS = 60 * 60_000

/** Retry attempts for transient fetch failures. */
const MAX_FETCH_ATTEMPTS = 3
/** Backoff before each retry, in milliseconds. */
const RETRY_DELAYS_MS = [250, 600] as const

/** Balance fetch dependencies plus an injectable retry delay for tests. */
export interface BalanceFetchDeps extends BalanceDeps {
  /** Sleep between retry attempts; defaults to a timer. */
  readonly delay?: (milliseconds: number) => Promise<void>
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, milliseconds) })
}

/**
 * Fetch the primary balance endpoint, retrying thrown network errors and HTTP
 * 5xx responses up to three attempts. Other statuses and aborted calls return
 * or throw on the first attempt.
 */
async function fetchWithRetry(url: string, init: RequestInit, deps: BalanceFetchDeps): Promise<Response> {
  const delay = deps.delay ?? wait
  let lastResponse: Response | undefined
  let lastError: unknown
  for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt += 1) {
    if (attempt > 0 && deps.signal?.aborted === true) break
    try {
      const response = await deps.fetch(url, init)
      if (response.status < 500) return response
      lastResponse = response
      lastError = undefined
    } catch (error) {
      lastResponse = undefined
      lastError = error
      if (deps.signal?.aborted === true) throw error
    }
    if (attempt < MAX_FETCH_ATTEMPTS - 1) {
      await delay(RETRY_DELAYS_MS[attempt] ?? 0)
    }
  }
  if (lastResponse !== undefined) return lastResponse
  throw lastError
}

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

/**
 * Fold an adapter's follow-up read into its parsed windows. The follow-up only
 * refines, so a failed read or an unusable payload keeps the parsed windows.
 */
async function refineWindows(
  adapter: BalanceAdapter,
  deps: BalanceDeps,
  apiKey: string | undefined,
  windows: readonly BalanceWindow[],
): Promise<readonly BalanceWindow[]> {
  const refine = adapter.refine
  if (refine === undefined) return windows
  try {
    const response = await deps.fetch(refine.url, {
      headers: refine.headers(apiKey),
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    })
    if (!response.ok) return windows
    return refine.merge(windows, await response.json())
  } catch {
    return windows
  }
}

/** Fetch one adapter's balance. */
export async function fetchBalance(adapter: BalanceAdapter, deps: BalanceFetchDeps): Promise<BalanceFetchResult> {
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
    response = await fetchWithRetry(adapter.url, {
      headers: adapter.headers(apiKey),
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    }, deps)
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
  let windows: readonly BalanceWindow[]
  try {
    windows = adapter.parse(payload)
  } catch (error) {
    return { ok: false, provider: adapter.provider, errorKind: "upstream-changed", message: messageOf(error) }
  }
  return {
    ok: true,
    provider: adapter.provider,
    windows: await refineWindows(adapter, deps, apiKey, windows),
    fetchedAt: deps.now().toISOString(),
  }
}

/** Refresh every adapter; one failure does not block the others. */
export async function refreshAllBalances(
  adapters: readonly BalanceAdapter[],
  deps: BalanceFetchDeps,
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
