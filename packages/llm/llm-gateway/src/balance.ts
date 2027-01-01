/**
 * Balance aggregation for `/admin/balance` and `/admin/overview`. Each
 * provider is read through its `@matter/llm-balance` adapter with bounded
 * concurrency, per-provider timeout, and failure isolation; one failure never
 * blocks the others. The combined result is cached for 60 seconds.
 *
 * @module @matter/llm-gateway/balance
 */

import {
  amrBalance,
  commandcodeBalance,
  deepseekBalance,
  fetchBalance,
  minimaxBalance,
  opencodeGoBalance,
  openrouterBalance,
  vercelBalance,
  zaiBalance,
  type BalanceAdapter,
  type BalanceBillingMode,
  type BalanceFetchResult,
  type BalancePlanInfo,
  type BalanceSpend,
  type BalanceWindow,
} from "@matter/llm-balance"
import {
  GATEWAY_PROVIDER_IDS,
  PROVIDER_LABELS,
  type GatewayConfig,
  type GatewayProviderId,
} from "./config.ts"
import type { CredentialResolver } from "./credentials.ts"
import { safeMessage, type Logger } from "./logs.ts"

/** Balance cache lifetime in milliseconds. */
export const BALANCE_CACHE_TTL_MS = 60_000

/** Upper bound for one provider balance read; slow upstreams never block the panel. */
export const BALANCE_ADAPTER_TIMEOUT_CAP_MS = 5_000

/** Billing posture for providers without a balance adapter (e.g. Gemini). */
const PROVIDER_BILLING_MODES: Partial<Record<GatewayProviderId, BalanceBillingMode>> = {
  "opencode-go": "plan",
  commandcode: "plan",
  zai: "plan",
  minimax: "plan",
  amr: "plan",
  deepseek: "payg",
  openrouter: "payg",
  vercel: "plan",
  gemini: "payg",
}

/** Failure category surfaced on an unavailable provider row. */
export type BalanceUnavailableReason =
  | "no_adapter"
  | "auth"
  | "quota"
  | "upstream-changed"
  | "network"
  | "timeout"

/** One normalized balance window without the raw upstream payload. */
export interface BalanceProviderWindow {
  readonly id: string
  readonly label: string
  readonly unit: BalanceWindow["unit"]
  readonly currency?: string
  readonly remaining?: number
  readonly total?: number
  readonly used?: number
  readonly resetsAt?: string
}

/** One provider's balance summary row. */
export interface BalanceProviderRow {
  readonly provider: GatewayProviderId
  readonly displayName: string
  /** How the provider charges: a subscription plan or metered API balance. */
  readonly billingMode?: BalanceBillingMode
  /** Plan/subscription facts, when upstream exposes them. */
  readonly plan?: BalancePlanInfo
  readonly available: boolean
  readonly currency?: string
  readonly remaining?: number
  readonly total?: number
  readonly used?: number
  readonly resetsAt?: string
  /** Provider-reported metered spend windows, when upstream exposes them. */
  readonly spend?: readonly BalanceSpend[]
  readonly error?: string
  readonly reason?: BalanceUnavailableReason
  /** Every window reported by the adapter; empty when unavailable. */
  readonly windows: readonly BalanceProviderWindow[]
}

/** Aggregated balance response returned by `/admin/balance`. */
export interface BalanceSummary {
  readonly checkedAt: string
  readonly providers: readonly BalanceProviderRow[]
}

/** Built-in adapter set for the providers with upstream balance endpoints. */
export function defaultBalanceAdapters(): readonly BalanceAdapter[] {
  return [
    deepseekBalance(),
    opencodeGoBalance(),
    commandcodeBalance(),
    zaiBalance(),
    minimaxBalance(),
    openrouterBalance(),
    vercelBalance(),
    amrBalance(),
  ]
}

/** Options for {@link BalanceAggregator}. */
export interface BalanceAggregatorOptions {
  readonly config: GatewayConfig
  readonly credentials: CredentialResolver
  readonly fetchImpl: typeof fetch
  readonly now: () => Date
  /** Adapter override for tests; defaults to {@link defaultBalanceAdapters}. */
  readonly adapters?: readonly BalanceAdapter[]
  /** Per-provider timeout; defaults to `config.upstreamTimeoutMs`. */
  readonly timeoutMs?: number
  readonly cacheTtlMs?: number
  readonly logger?: Logger
}

function normalizeWindow(window: BalanceWindow): BalanceProviderWindow {
  return {
    id: window.id,
    label: window.label,
    unit: window.unit,
    ...(window.currency === undefined ? {} : { currency: window.currency }),
    ...(window.quotaRemaining === undefined ? {} : { remaining: window.quotaRemaining }),
    ...(window.quotaTotal === undefined ? {} : { total: window.quotaTotal }),
    ...(window.quotaUsed === undefined ? {} : { used: window.quotaUsed }),
    ...(window.resetAt === undefined ? {} : { resetsAt: window.resetAt }),
  }
}

/** Money windows first (CNY preferred), then the first reported window. */
function primaryWindow(windows: readonly BalanceWindow[]): BalanceWindow | undefined {
  const money = windows.filter((window) => window.unit === "money")
  const cny = money.find((window) => window.currency === "CNY")
  return cny ?? money[0] ?? windows[0]
}

function unavailable(
  provider: GatewayProviderId,
  reason: BalanceUnavailableReason,
  error: string,
  billingMode?: BalanceBillingMode,
): BalanceProviderRow {
  return {
    provider,
    displayName: PROVIDER_LABELS[provider],
    ...(billingMode === undefined ? {} : { billingMode }),
    available: false,
    error,
    reason,
    windows: [],
  }
}

type TimedBalanceResult = BalanceFetchResult & { readonly timedOut?: boolean }

function rowFromResult(
  provider: GatewayProviderId,
  result: TimedBalanceResult,
  billingMode?: BalanceBillingMode,
): BalanceProviderRow {
  if (!result.ok) return unavailable(provider, result.timedOut === true ? "timeout" : result.errorKind, safeMessage(result.message, 200), billingMode)
  if (result.windows.length === 0) return unavailable(provider, "upstream-changed", "adapter returned no balance windows", billingMode)
  const primary = primaryWindow(result.windows)
  const windows = result.windows.map(normalizeWindow)
  return {
    provider,
    displayName: PROVIDER_LABELS[provider],
    ...(billingMode === undefined ? {} : { billingMode }),
    ...(result.plan === undefined ? {} : { plan: result.plan }),
    available: true,
    ...(primary?.currency === undefined ? {} : { currency: primary.currency }),
    ...(primary?.quotaRemaining === undefined ? {} : { remaining: primary.quotaRemaining }),
    ...(primary?.quotaTotal === undefined ? {} : { total: primary.quotaTotal }),
    ...(primary?.quotaUsed === undefined ? {} : { used: primary.quotaUsed }),
    ...(primary?.resetAt === undefined ? {} : { resetsAt: primary.resetAt }),
    ...(result.spend === undefined ? {} : { spend: result.spend }),
    windows,
  }
}

/**
 * Reads provider balances through adapters and caches the combined summary.
 * Concurrent callers share one in-flight collection.
 */
export class BalanceAggregator {
  private readonly adaptersByProvider: ReadonlyMap<string, BalanceAdapter>
  private readonly config: GatewayConfig
  private readonly credentials: CredentialResolver
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date
  private readonly timeoutMs: number
  private readonly cacheTtlMs: number
  private readonly logger: Logger | undefined
  private cache: { readonly at: number; readonly summary: BalanceSummary } | undefined
  private inflight: Promise<BalanceSummary> | undefined

  constructor(options: BalanceAggregatorOptions) {
    const adapters = options.adapters ?? defaultBalanceAdapters()
    this.adaptersByProvider = new Map(adapters.map((adapter) => [adapter.provider, adapter]))
    this.config = options.config
    this.credentials = options.credentials
    this.fetchImpl = options.fetchImpl
    this.now = options.now
    this.timeoutMs = options.timeoutMs ?? options.config.upstreamTimeoutMs
    this.cacheTtlMs = options.cacheTtlMs ?? BALANCE_CACHE_TTL_MS
    this.logger = options.logger
  }

  /** Provider ids that have a balance adapter. */
  get adapterProviders(): readonly string[] {
    return [...this.adaptersByProvider.keys()]
  }

  /** Drop the cached summary. */
  invalidate(): void {
    this.cache = undefined
  }

  /** Whether a background refresh is currently running. */
  get refreshing(): boolean {
    return this.inflight !== undefined
  }

  /** Last cached summary, even when stale; never triggers a network read. */
  peek(): BalanceSummary | undefined {
    return this.cache?.summary
  }

  private startRefresh(): Promise<BalanceSummary> {
    if (this.inflight !== undefined) return this.inflight
    const run = this.collect()
      .then((summary) => {
        this.cache = { at: this.now().getTime(), summary }
        return summary
      })
      .finally(() => {
        this.inflight = undefined
      })
    this.inflight = run
    return run
  }

  /**
   * Return the cached summary when younger than the cache TTL. Once stale,
   * return the cached summary immediately and refresh in the background; only
   * a cold cache without any previous summary waits for the adapters.
   * Failures are isolated per provider.
   */
  async get(): Promise<BalanceSummary> {
    const current = this.now().getTime()
    if (this.cache !== undefined) {
      if (current - this.cache.at >= this.cacheTtlMs) void this.startRefresh()
      return this.cache.summary
    }
    return this.startRefresh()
  }

  private async collect(): Promise<BalanceSummary> {
    const rows = await Promise.all(GATEWAY_PROVIDER_IDS.map((provider) => this.collectOne(provider)))
    return { checkedAt: this.now().toISOString(), providers: rows }
  }

  private credentialFor(provider: GatewayProviderId, adapter: BalanceAdapter): { resolve(reference: string): Promise<string | undefined> } {
    return {
      resolve: async (reference: string) => {
        if (adapter.credentialRef === undefined) return undefined
        if (adapter.credentialMode === "reference") {
          return this.credentials.resolveCredentialReference(adapter.credentialRef ?? reference)
        }
        try {
          const fromProvider = await this.credentials.resolveStandardKey(provider, this.config.providers[provider])
          if (fromProvider !== undefined) return fromProvider
        } catch {
          // Fall through to the reference lookup.
        }
        return this.credentials.resolveCredentialReference(adapter.credentialRef ?? reference)
      },
    }
  }

  private async collectOne(provider: GatewayProviderId): Promise<BalanceProviderRow> {
    const adapter = this.adaptersByProvider.get(provider)
    if (adapter === undefined) {
      return unavailable(provider, "no_adapter", `no balance adapter for provider ${provider}`, PROVIDER_BILLING_MODES[provider])
    }
    const result = await this.fetchWithTimeout(provider, adapter)
    if (!result.ok) {
      this.logger?.warn(`balance ${provider} unavailable (${result.timedOut === true ? "timeout" : result.errorKind}): ${safeMessage(result.message, 160)}`)
    }
    return rowFromResult(provider, result, adapter.billingMode)
  }

  private async fetchWithTimeout(provider: GatewayProviderId, adapter: BalanceAdapter): Promise<TimedBalanceResult> {
    const controller = new AbortController()
    const timeoutMs = Math.min(adapter.timeoutMs ?? this.timeoutMs, BALANCE_ADAPTER_TIMEOUT_CAP_MS)
    const timeoutMessage = `balance request timed out after ${String(timeoutMs)}ms`
    let timedOut = false
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<TimedBalanceResult>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
        resolve({ ok: false, provider, errorKind: "network", message: timeoutMessage, timedOut: true })
      }, timeoutMs)
      timer.unref?.()
    })
    try {
      const result = await Promise.race([
        fetchBalance(adapter, {
          fetch: this.fetchImpl,
          credential: this.credentialFor(provider, adapter),
          now: this.now,
          signal: controller.signal,
        }),
        timeout,
      ])
      if (timedOut) return { ok: false, provider, errorKind: "network", message: timeoutMessage, timedOut: true }
      return result
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}
