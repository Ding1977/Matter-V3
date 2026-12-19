/**
 * Host service published as `ctx.llmAgent`.
 *
 * The service is the product-layer side channel for agent upstreams: route
 * status, quota windows, accounts, and diagnostics. It deliberately does not
 * expose credits or quota through `LlmModelInfo`.
 *
 * @module @matter/llm-agent/service
 */

import type { LlmModelInfo, LlmResolvedModelInfo } from "@deepseek-ai/dsh-llm"
import type { AgentAccount, AgentQuotaWindow, AgentTokenCost, AgentUpstream } from "./contract.ts"
import type { AgentDiagnostic } from "./diagnostics.ts"
import type { AgentRegistry, AgentRouteDescriptor, AgentUpstreamStatus } from "./registry.ts"

/** Construction options for the host service. */
export interface LlmAgentServiceOptions {
  /** Registry that owns adapter registration and diagnostics. */
  readonly registry: AgentRegistry
  /** Routes currently configured by the host. */
  readonly routes: readonly AgentRouteDescriptor[]
  /** Vendor upstreams keyed by `id`. */
  readonly upstreams: readonly AgentUpstream[]
}

/** Billing facts one route publishes per model. */
export interface AgentBillingFacts {
  /** Relative credit multipliers keyed by model id. */
  readonly multipliers: Readonly<Record<string, number>>
  /** Per-million-token prices keyed by model id. */
  readonly costs: Readonly<Record<string, AgentTokenCost>>
}

/** Whether a published multiplier is usable. */
function isRate(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0
}

/** Whether a published price has three usable numbers. */
function isCompleteCost(cost: AgentTokenCost | undefined): cost is AgentTokenCost {
  if (cost === undefined) return false
  const rates = [cost.input, cost.output, ...(cost.cacheRead === undefined ? [] : [cost.cacheRead])]
  return cost.currency !== "" && rates.every((rate) => Number.isFinite(rate) && rate >= 0)
}

/** Read facade for agent upstream status and quota. */
export class LlmAgentService {
  private readonly registry: AgentRegistry
  private readonly upstreams: Map<string, AgentUpstream>
  private routes: Map<string, AgentRouteDescriptor>

  /**
   * @param options - registry, routes, and upstreams.
   */
  constructor(options: LlmAgentServiceOptions) {
    this.registry = options.registry
    this.upstreams = new Map(options.upstreams.map((upstream) => [upstream.id, upstream]))
    this.routes = new Map(options.routes.map((route) => [route.provider, route]))
  }

  /** Current route statuses in configuration order. */
  listUpstreams(): readonly AgentUpstreamStatus[] {
    return this.registry.statuses()
  }

  /** Accounts the route can dispatch with. */
  accounts(provider: string): readonly AgentAccount[] {
    return this.upstreamFor(provider)?.pool.accounts() ?? []
  }

  /**
   * Read quota windows for one route.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor request.
   * @returns quota windows, or an empty list when the route or read is unavailable.
   */
  async quota(provider: string, signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]> {
    const upstream = this.upstreamFor(provider)
    if (upstream === undefined) {
      this.registry.report("warn", "quota-failed", `unknown agent route ${provider}`, provider)
      return []
    }
    const accounts = upstream.pool.accounts()
    if (accounts.length === 0) {
      this.registry.report("warn", "quota-failed", `route ${provider} has no account`, provider)
      return []
    }
    const results = await Promise.allSettled(accounts.map((account) => upstream.quota(account, signal)))
    const windows: AgentQuotaWindow[] = []
    for (const [index, result] of results.entries()) {
      const account = accounts[index]
      if (result.status === "fulfilled") {
        for (const window of result.value) {
          windows.push(window.accountId === undefined ? { ...window, accountId: account.id } : window)
        }
        continue
      }
      this.registry.report(
        "warn",
        "quota-failed",
        `${account.id}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        provider,
      )
    }
    return windows
  }

  /**
   * Apply model-settings availability to one configured route.
   * @param provider - route id; unknown ids are ignored.
   * @param models - allowed model ids, or undefined to clear the restriction.
   */
  setServedModels(provider: string, models: readonly string[] | undefined): void {
    this.registry.setServedModels(provider, models)
  }

  /**
   * Read one registered route's upstream catalog independent of the
   * model-settings allowlist.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor listing request.
   * @returns every model the adapter advertises upstream.
   */
  async catalogModels(provider: string, signal?: AbortSignal): Promise<readonly LlmModelInfo[]> {
    return this.registry.catalogModels(provider, signal)
  }

  /**
   * Resolve exact upstream model facts independent of the model-settings allowlist.
   * @param provider - registered route id.
   * @param model - exact model id.
   * @param signal - cancellation for the vendor listing request.
   * @returns resolved facts from the upstream catalog.
   */
  async resolveCatalogModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return this.registry.resolveCatalogModel(provider, model, signal)
  }

  /** Replace the configured routes and re-run registration preflight. */
  async reload(routes: readonly AgentRouteDescriptor[]): Promise<readonly AgentUpstreamStatus[]> {
    const statuses = await this.registry.reload(routes)
    this.routes = new Map(routes.map((route) => [route.provider, route]))
    return statuses
  }

  /**
   * Read the billing facts one route publishes per model: a relative credit
   * multiplier, a per-million-token price, or neither. One vendor read serves
   * both, and unusable numbers are dropped instead of reaching a price book.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor request.
   * @returns multipliers and token costs keyed by model id.
   */
  async billingFacts(provider: string, signal?: AbortSignal): Promise<AgentBillingFacts> {
    const upstream = this.upstreamFor(provider)
    if (upstream === undefined) return { multipliers: {}, costs: {} }
    const account = upstream.pool.accounts()[0]
    if (account === undefined) return { multipliers: {}, costs: {} }
    try {
      const models = await upstream.listModels(account, signal)
      const multipliers: Record<string, number> = {}
      const costs: Record<string, AgentTokenCost> = {}
      for (const model of models) {
        if (isRate(model.creditMultiplier)) multipliers[model.id] = model.creditMultiplier
        if (isCompleteCost(model.cost)) costs[model.id] = model.cost
      }
      return { multipliers, costs }
    } catch (error) {
      this.registry.report(
        "warn",
        "catalog-failed",
        error instanceof Error ? error.message : String(error),
        provider,
      )
      return { multipliers: {}, costs: {} }
    }
  }

  /** Retained diagnostics for settings and support. */
  diagnostics(): readonly AgentDiagnostic[] {
    return this.registry.diagnostics()
  }

  private upstreamFor(provider: string): AgentUpstream | undefined {
    const route = this.routes.get(provider)
    return route === undefined ? undefined : this.upstreams.get(route.upstream)
  }
}
