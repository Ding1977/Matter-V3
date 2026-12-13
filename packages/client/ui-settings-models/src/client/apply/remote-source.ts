/**
 * Client adapter over the generated `llmAdmin` Remote namespace.
 *
 * @module @matter/ui-settings-models/client/apply/remote-source
 */

import type {
  AdminBalance,
  AdminModel,
  AdminProvider,
  AdminUsagePoint,
  LlmAdminSnapshot,
} from "@matter/llm-controller/types"
import type { LlmDashboard, ModelCard, ProviderCard } from "@matter/llm-controller"
import type { BalanceRow, LedgerUnit, UsagePoint } from "@matter/llm-ledger"
import type {
  ModelsSectionActions,
  ModelsSectionData,
  ModelsSectionSource,
} from "../contract/index.ts"

/** One Remote outcome. */
type RemoteResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error }

/** Generated `llmAdmin` namespace surface used by the section. */
export interface LlmAdminRemote {
  snapshot(): Promise<RemoteResult<LlmAdminSnapshot>>
  setProviderEnabled(provider: string, enabled: boolean): Promise<RemoteResult<void>>
  setModelsEnabled(provider: string, enabled: boolean): Promise<RemoteResult<void>>
  refreshCatalog(provider: string): Promise<RemoteResult<void>>
  patchOverlay(provider: string, model: string, edit: { readonly hidden?: boolean; readonly blocked?: boolean; readonly alias?: string }): Promise<RemoteResult<void>>
  applyServing(provider?: string): Promise<RemoteResult<void>>
  refreshBalances(): Promise<RemoteResult<void>>
}

/** Unwrap one Remote result or throw its error. */
function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}

/** Usage point passthrough. */
function usageOf(point: AdminUsagePoint): UsagePoint {
  return {
    bucket: point.bucket,
    input: point.input,
    output: point.output,
    cacheRead: point.cacheRead,
    cacheWrite: point.cacheWrite,
    requests: point.requests,
    ...(point.cost === undefined ? {} : { cost: point.cost }),
    currency: point.currency,
  }
}

/** Balance row mapping. */
function balanceOf(balance: AdminBalance): BalanceRow {
  return {
    provider: "",
    scope: "window",
    ...(balance.windowId === undefined ? {} : { windowId: balance.windowId }),
    unit: balance.unit as LedgerUnit,
    ...(balance.quotaRemaining === undefined ? {} : { quotaRemaining: balance.quotaRemaining }),
    ...(balance.quotaTotal === undefined ? {} : { quotaTotal: balance.quotaTotal }),
    ...(balance.currency === undefined ? {} : { currency: balance.currency }),
    ...(balance.resetAt === undefined ? {} : { resetAt: balance.resetAt }),
    fetchedAt: "",
    stale: balance.stale,
    ...(balance.errorKind === undefined ? {} : { errorKind: balance.errorKind as BalanceRow["errorKind"] }),
  }
}

/** Provider card mapping. */
function providerOf(provider: AdminProvider): ProviderCard {
  return {
    provider: provider.provider,
    displayName: provider.displayName,
    enabled: provider.enabled,
    inCatalog: provider.inCatalog,
    servingMode: "all",
    modelCount: provider.modelCount,
    selectableCount: provider.selectableCount,
    ...(provider.billingMode === undefined ? {} : { billingMode: provider.billingMode as ProviderCard["billingMode"] }),
    ...(provider.planId === undefined ? {} : { planId: provider.planId }),
    currency: "CNY",
    balances: provider.balances.map((balance) => ({ ...balanceOf(balance), provider: provider.provider })),
    month: usageOf(provider.month),
  }
}

/** Model card mapping. */
function modelOf(model: AdminModel): ModelCard {
  return {
    provider: model.provider,
    model: model.model,
    name: model.displayName,
    displayName: model.displayName,
    ...(model.badge === undefined ? {} : { badge: model.badge }),
    type: "chat",
    status: model.status as ModelCard["status"],
    source: "pi-ai",
    factsHash: "",
    providerEnabled: true,
    providerInCatalog: true,
    inCatalog: true,
    served: model.served,
    selectable: model.selectable,
    hidden: model.hidden,
    blocked: model.blocked,
    pinned: false,
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(model.inputModalities === undefined ? {} : { inputModalities: model.inputModalities as ModelCard["inputModalities"] }),
    ...(model.referenceCost === undefined
      ? {}
      : { referenceCost: { ...model.referenceCost, currency: model.referenceCost.currency } }),
    ...(model.quote === undefined
      ? {}
      : {
          quote: {
            provider: model.provider,
            model: model.model,
            currency: model.quote.currency,
            unit: "per_million_tokens",
            rates: { input: model.quote.input, output: model.quote.output },
            applied: model.quote.applied ?? [],
            ...(model.quote.nextChangeAt === undefined ? {} : { nextChangeAt: model.quote.nextChangeAt }),
            pricingRef: "remote",
          },
        }),
    ...(model.priceState === undefined ? {} : { priceState: model.priceState as ModelCard["priceState"] }),
  }
}

/** Dashboard mapping. */
function dashboardOf(snapshot: LlmAdminSnapshot): LlmDashboard | undefined {
  const dashboard = snapshot.dashboard
  if (dashboard === undefined) return undefined
  return {
    month: usageOf(dashboard.month),
    balances: [],
    heatmap: dashboard.heatmap.map(usageOf),
    providers: dashboard.providers.map((card) => ({
      provider: card.provider,
      usage: usageOf(card.usage),
      balances: [],
    })),
    priceStates: dashboard.priceStates.map((state) => ({
      provider: state.provider,
      model: state.model,
      state: state.state as LlmDashboard["priceStates"][number]["state"],
      currency: state.currency,
      ...(state.nextChangeAt === undefined ? {} : { nextChangeAt: state.nextChangeAt }),
    })),
  }
}

/** Build the section source over one Remote namespace. */
export function createRemoteModelsSource(
  getRemote: () => LlmAdminRemote,
  mounting: Promise<unknown>,
): ModelsSectionSource {
  const ready = (): Promise<LlmAdminRemote> => mounting.then(() => getRemote())
  const actions: ModelsSectionActions = {
    setProviderEnabled: async (provider, enabled) => {
      const remote = await ready()
      unwrap(await remote.setProviderEnabled(provider, enabled))
    },
    setModelsEnabled: async (provider, enabled) => {
      const remote = await ready()
      unwrap(await remote.setModelsEnabled(provider, enabled))
    },
    refreshCatalog: async (provider) => {
      const remote = await ready()
      unwrap(await remote.refreshCatalog(provider))
    },
    patchOverlay: async (provider, model, edit) => {
      const remote = await ready()
      unwrap(await remote.patchOverlay(provider, model, edit))
    },
    applyServing: async (provider) => {
      const remote = await ready()
      unwrap(await remote.applyServing(provider))
    },
    refreshBalances: async () => {
      const remote = await ready()
      unwrap(await remote.refreshBalances())
    },
  }
  return {
    async load(): Promise<ModelsSectionData> {
      const remote = await ready()
      const snapshot = unwrap(await remote.snapshot())
      const dashboard = dashboardOf(snapshot)
      return {
        providers: snapshot.providers.map(providerOf),
        models: snapshot.models.map(modelOf),
        ...(dashboard === undefined ? {} : { dashboard }),
        usageHistory: snapshot.usageHistory,
        usage: snapshot.usage,
      }
    },
    actions,
  }
}
