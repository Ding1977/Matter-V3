/**
 * Host service published as `ctx.llmAgent`.
 *
 * The service is the product-layer side channel for agent upstreams: route
 * status, quota windows, accounts, and diagnostics. It deliberately does not
 * expose credits or quota through `LlmModelInfo`.
 *
 * @module @matter/llm-agent/service
 */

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

  /** Replace the configured routes and re-run registration preflight. */
  async reload(routes: readonly AgentRouteDescriptor[]): Promise<readonly AgentUpstreamStatus[]> {
    const statuses = await this.registry.reload(routes)
    this.routes = new Map(routes.map((route) => [route.provider, route]))
    return statuses
  }

  /**
   * Read the credit multiplier each model of one route bills at.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor request.
   * @returns multipliers keyed by model id; empty when the vendor publishes none.
   */
  async creditMultipliers(provider: string, signal?: AbortSignal): Promise<Readonly<Record<string, number>>> {
    const upstream = this.upstreamFor(provider)
    if (upstream === undefined) return {}
    const account = upstream.pool.accounts()[0]
    if (account === undefined) return {}
    try {
      const models = await upstream.listModels(account, signal)
      const multipliers: Record<string, number> = {}
      for (const model of models) {
        if (model.creditMultiplier === undefined) continue
        multipliers[model.id] = model.creditMultiplier
      }
      return multipliers
    } catch (error) {
      this.registry.report(
        "warn",
        "catalog-failed",
        error instanceof Error ? error.message : String(error),
        provider,
      )
      return {}
    }
  }

  /**
   * Read the published token price of each model of one route.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor request.
   * @returns per-million-token rates keyed by model id; empty when the vendor lists no price.
   */
  async modelCosts(provider: string, signal?: AbortSignal): Promise<Readonly<Record<string, AgentTokenCost>>> {
    const upstream = this.upstreamFor(provider)
    if (upstream === undefined) return {}
    const account = upstream.pool.accounts()[0]
    if (account === undefined) return {}
    try {
      const models = await upstream.listModels(account, signal)
      const costs: Record<string, AgentTokenCost> = {}
      for (const model of models) {
        if (model.cost === undefined) continue
        costs[model.id] = model.cost
      }
      return costs
    } catch (error) {
      this.registry.report(
        "warn",
        "catalog-failed",
        error instanceof Error ? error.message : String(error),
        provider,
      )
      return {}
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
