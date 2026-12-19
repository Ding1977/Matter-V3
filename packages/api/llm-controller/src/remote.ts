/**
 * Host `@Remote` service for the Models settings page. The service exposes a
 * JSON-safe wire shape; UI-only fields (unknown compat/raw payloads) stay local.
 *
 * @module @matter/llm-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import type { LlmAccountingController } from "@matter/llm-accounting-controller"
import type { LlmController } from "./controller.ts"
import type { LlmDashboard, ModelCard, ProviderCard } from "./controller.ts"
import type { TokenPressure } from "./token-meter.ts"

/** JSON-safe usage point. */
export interface AdminUsagePoint {
  /** Bucket. */
  readonly bucket: string
  /** Input tokens. */
  readonly input: number
  /** Output tokens. */
  readonly output: number
  /** Cache-read tokens. */
  readonly cacheRead: number
  /** Cache-write tokens. */
  readonly cacheWrite: number
  /** Requests. */
  readonly requests: number
  /** Cost. */
  readonly cost?: number
  /** Currency. */
  readonly currency: string
}

/** JSON-safe balance row. */
export interface AdminBalance {
  /** Window id or scope. */
  readonly windowId?: string
  /** Billing unit. */
  readonly unit: string
  /** Remaining. */
  readonly quotaRemaining?: number
  /** Total. */
  readonly quotaTotal?: number
  /** Currency. */
  readonly currency?: string
  /** Reset instant. */
  readonly resetAt?: string
  /** Stale flag. */
  readonly stale: boolean
  /** Failure kind. */
  readonly errorKind?: string
}

/** JSON-safe provider row. */
export interface AdminProvider {
  /** Provider id. */
  readonly provider: string
  /** Display name. */
  readonly displayName: string
  /** Soft-disable state. */
  readonly enabled: boolean
  /** Catalog membership. */
  readonly inCatalog: boolean
  /** Billing mode. */
  readonly billingMode?: string
  /** Plan id. */
  readonly planId?: string
  /** Model count. */
  readonly modelCount: number
  /** Selectable count. */
  readonly selectableCount: number
  /** Current month. */
  readonly month: AdminUsagePoint
  /** Balances. */
  readonly balances: readonly AdminBalance[]
}

/** JSON-safe model row. */
export interface AdminModel {
  /** Provider id. */
  readonly provider: string
  /** Model id. */
  readonly model: string
  /** Display name. */
  readonly displayName: string
  /** Display badge. */
  readonly badge?: {
    readonly text: string
    readonly tone: "neutral" | "info" | "success" | "warning"
  }
  /** Status. */
  readonly status: string
  /** Served. */
  readonly served: boolean
  /** Selectable. */
  readonly selectable: boolean
  /** Hidden. */
  readonly hidden: boolean
  /** Blocked. */
  readonly blocked: boolean
  /** Context capacity. */
  readonly contextWindow?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Input modalities. */
  readonly inputModalities?: readonly string[]
  /** Reference cost. */
  readonly referenceCost?: {
    readonly input: number
    readonly output: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly currency: string
  }
  /** Effective rates. */
  readonly quote?: {
    readonly input: number
    readonly output: number
    readonly currency: string
    readonly applied?: readonly { readonly kind: "window" | "promotion"; readonly id: string; readonly label: string }[]
    readonly nextChangeAt?: string
  }
  /** Current price state. */
  readonly priceState?: string
}

/** JSON-safe page snapshot. */
export interface LlmAdminSnapshot {
  /** Providers. */
  readonly providers: readonly AdminProvider[]
  /** Models. */
  readonly models: readonly AdminModel[]
  /** Dashboard. */
  readonly dashboard?: {
    readonly month: AdminUsagePoint
    readonly heatmap: readonly AdminUsagePoint[]
    readonly providers: readonly { readonly provider: string; readonly usage: AdminUsagePoint }[]
    readonly priceStates: readonly { readonly provider: string; readonly model: string; readonly state: string; readonly currency: string; readonly nextChangeAt?: string }[]
  }
  /** Locally recorded upstream usage observations. */
  readonly usageHistory: readonly { readonly at: string; readonly used: number }[]
  /** Daily usage per provider, with the feed it came from. */
  readonly usage: Readonly<Record<string, AdminProviderUsage>>
}

/** One provider's daily usage history on the wire. */
export interface AdminProviderUsage {
  /** Upstream console history, or this machine's ledger. */
  readonly source: "upstream" | "ledger"
  /** Rows in ascending day order. */
  readonly days: readonly { readonly date: string; readonly cost: number; readonly currency: string; readonly tokens: number; readonly requests: number }[]
}

/** One overlay edit accepted over the wire. */
export interface ModelOverlayEdit {
  /** Hide from the picker. */
  readonly hidden?: boolean
  /** Reject execution. */
  readonly blocked?: boolean
  /** Display alias; empty string clears it. */
  readonly alias?: string
}

/** Map one dashboard to the wire shape. */
function dashboardOf(dashboard: LlmDashboard): NonNullable<LlmAdminSnapshot["dashboard"]> {
  return {
    month: dashboard.month,
    heatmap: dashboard.heatmap,
    providers: dashboard.providers.map((card) => ({ provider: card.provider, usage: card.usage })),
    priceStates: dashboard.priceStates.map((state) => ({
      provider: state.provider,
      model: state.model,
      state: state.state,
      currency: state.currency,
      ...(state.nextChangeAt === undefined ? {} : { nextChangeAt: state.nextChangeAt }),
    })),
  }
}

/** Map one provider card to the wire shape. */
function providerOf(provider: ProviderCard): AdminProvider {
  return {
    provider: provider.provider,
    displayName: provider.displayName,
    enabled: provider.enabled,
    inCatalog: provider.inCatalog,
    ...(provider.billingMode === undefined ? {} : { billingMode: provider.billingMode }),
    ...(provider.planId === undefined ? {} : { planId: provider.planId }),
    modelCount: provider.modelCount,
    selectableCount: provider.selectableCount,
    month: provider.month,
    balances: provider.balances.map((balance) => ({
      ...(balance.windowId === undefined ? {} : { windowId: balance.windowId }),
      unit: balance.unit,
      ...(balance.quotaRemaining === undefined ? {} : { quotaRemaining: balance.quotaRemaining }),
      ...(balance.quotaTotal === undefined ? {} : { quotaTotal: balance.quotaTotal }),
      ...(balance.currency === undefined ? {} : { currency: balance.currency }),
      ...(balance.resetAt === undefined ? {} : { resetAt: balance.resetAt }),
      stale: balance.stale,
      ...(balance.errorKind === undefined ? {} : { errorKind: balance.errorKind }),
    })),
  }
}

/** Map one model card to the wire shape. */
function modelOf(model: ModelCard): AdminModel {
  return {
    provider: model.provider,
    model: model.model,
    displayName: model.displayName,
    ...(model.badge === undefined ? {} : { badge: model.badge }),
    status: model.status,
    served: model.served,
    selectable: model.selectable,
    hidden: model.hidden,
    blocked: model.blocked,
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(model.inputModalities === undefined ? {} : { inputModalities: model.inputModalities }),
    ...(model.referenceCost === undefined
      ? {}
      : {
          referenceCost: {
            input: model.referenceCost.input,
            output: model.referenceCost.output,
            ...(model.referenceCost.cacheRead === undefined ? {} : { cacheRead: model.referenceCost.cacheRead }),
            ...(model.referenceCost.cacheWrite === undefined ? {} : { cacheWrite: model.referenceCost.cacheWrite }),
            currency: model.referenceCost.currency,
          },
        }),
    ...(model.quote === undefined
      ? {}
      : {
          quote: {
            input: model.quote.rates.input,
            output: model.quote.rates.output,
            currency: model.quote.currency,
            applied: model.quote.applied.map((entry) => ({ kind: entry.kind, id: entry.id, label: entry.label })),
            ...(model.quote.nextChangeAt === undefined ? {} : { nextChangeAt: model.quote.nextChangeAt }),
          },
        }),
    ...(model.priceState === undefined ? {} : { priceState: model.priceState }),
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Models settings Remote service. */
    llmModelsAdmin: LlmAdminService
  }
}

/** Models settings Remote service (wire namespace `llmModelsAdmin`). */
export class LlmAdminService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param read - read facade.
   * @param write - write facade.
   * @param refreshBalancesImpl - host balance refresh.
   * @param persistAvailabilityImpl - project the local model state into the
   *   provider's official settings or registered agent adapter so selectors
   *   read the same list.
   * @param refreshCatalogImpl - re-read the upstream model listing.
   * @param usageHistoryImpl - recorded upstream usage observations.
   * @param usageImpl - daily usage rows per provider and their source.
   */
  constructor(
    ctx: Context,
    private readonly ready: Promise<void>,
    private readonly read: () => LlmController,
    private readonly write: () => LlmAccountingController,
    private readonly refreshBalancesImpl: () => Promise<void>,
    private readonly persistAvailabilityImpl: (provider: string) => Promise<void>,
    private readonly refreshCatalogImpl: (provider: string) => Promise<void>,
    private readonly usageHistoryImpl: () => readonly { readonly at: string; readonly used: number }[],
    private readonly usageImpl: () => Readonly<Record<string, AdminProviderUsage>>,
    private readonly tokenPressureImpl: (sessionId: string) => TokenPressure | undefined,
  ) {
    super(ctx, "llmModelsAdmin")
  }

  /** Load the page snapshot. */
  @Remote("snapshot")
  async snapshot(): Promise<LlmAdminSnapshot> {
    await this.ready
    return {
      providers: this.read().listProviders().map(providerOf),
      models: this.read().listModels().map(modelOf),
      dashboard: dashboardOf(this.read().dashboard()),
      usageHistory: this.usageHistoryImpl(),
      usage: this.usageImpl(),
    }
  }

  /** Soft-enable or disable a provider. */
  @Remote("setProviderEnabled")
  async setProviderEnabled(provider: string, enabled: boolean): Promise<void> {
    await this.ready
    this.write().setProviderEnabled(provider, enabled)
    await this.persistAvailabilityImpl(provider)
  }

  /** Enable or disable every model of one provider in one transaction. */
  @Remote("setModelsEnabled")
  async setModelsEnabled(provider: string, enabled: boolean): Promise<void> {
    await this.ready
    const write = this.write()
    const read = this.read()
    write.setProviderEnabled(provider, enabled)
    for (const model of read.listModels(provider)) {
      write.patchOverlay(provider, model.model, { blocked: !enabled, hidden: false })
    }
    write.applyServing(provider)
    await this.persistAvailabilityImpl(provider)
  }

  /** Merge one model overlay edit. */
  @Remote("patchOverlay")
  async patchOverlay(provider: string, model: string, edit: ModelOverlayEdit): Promise<void> {
    await this.ready
    this.write().patchOverlay(provider, model, edit)
    await this.persistAvailabilityImpl(provider)
  }

  /** Recompute served ids and mirror availability to selectors. */
  @Remote("applyServing")
  async applyServing(provider?: string): Promise<void> {
    await this.ready
    this.write().applyServing(provider)
    if (provider !== undefined) {
      await this.persistAvailabilityImpl(provider)
      return
    }
    for (const row of this.read().listProviders()) await this.persistAvailabilityImpl(row.provider)
  }

  /** Re-read the upstream model listing and reconcile the catalog. */
  @Remote("refreshCatalog")
  async refreshCatalog(provider: string): Promise<void> {
    await this.ready
    await this.refreshCatalogImpl(provider)
  }

  /** Refresh upstream balances. */
  @Remote("refreshBalances")
  async refreshBalances(): Promise<void> {
    await this.ready
    await this.refreshBalancesImpl()
  }

  /** Read the official token meter's pressure for one resident session. */
  @Remote("tokenPressure")
  async tokenPressure(sessionId: string): Promise<TokenPressure | undefined> {
    await this.ready
    return this.tokenPressureImpl(sessionId)
  }
}
