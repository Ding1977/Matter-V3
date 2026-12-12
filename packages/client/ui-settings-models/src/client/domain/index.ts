/**
 * Pure page state and selectors for the Models settings section.
 *
 * @module @dsh/ui-settings-models/client/domain
 */

import type { ModelCard, ProviderCard } from "@dsh/llm-controller"
import type { AdminProviderUsage } from "@dsh/llm-controller/types"
import type { ModelsSectionData } from "../contract/index.ts"

/** Right-hand tabs. */
export type ModelsTab = "models" | "account"

/** Page state that survives provider switches. */
export interface ModelsPageState {
  /** Selected provider id. */
  readonly selectedProvider?: string
  /** Active tab. */
  readonly tab: ModelsTab
  /** Model search query. */
  readonly query: string
}

/**
 * Build the initial page state. Every provider starts collapsed; only an
 * explicit `initialProvider` opens one.
 * @param initialProvider - provider to open on mount.
 */
export function initialPageState(initialProvider?: string): ModelsPageState {
  return {
    ...(initialProvider === undefined ? {} : { selectedProvider: initialProvider }),
    tab: "models",
    query: "",
  }
}

/** Select one provider. */
export function selectProvider(state: ModelsPageState, provider: string): ModelsPageState {
  return { ...state, selectedProvider: provider }
}

/** Expand one provider, or collapse it when it is already open. */
export function toggleProvider(state: ModelsPageState, provider: string): ModelsPageState {
  return { ...state, selectedProvider: state.selectedProvider === provider ? undefined : provider }
}

/** Switch tabs. */
export function selectTab(state: ModelsPageState, tab: ModelsTab): ModelsPageState {
  return { ...state, tab }
}

/** Update the model query. */
export function setQuery(state: ModelsPageState, query: string): ModelsPageState {
  return { ...state, query }
}

/** Find one provider card. */
export function providerOf(data: ModelsSectionData, provider: string | undefined): ProviderCard | undefined {
  if (provider === undefined) return undefined
  return data.providers.find((item) => item.provider === provider)
}

/** Filter model rows by provider and query. */
export function visibleModels(data: ModelsSectionData, provider: string | undefined, query: string): readonly ModelCard[] {
  const trimmed = query.trim().toLowerCase()
  return data.models
    .filter((model) => provider === undefined || model.provider === provider)
    .filter((model) => trimmed.length === 0
      || model.displayName.toLowerCase().includes(trimmed)
      || model.model.toLowerCase().includes(trimmed))
}

/** Daily usage rows for one provider, when the host published any. */
export function usageOf(data: ModelsSectionData, provider: string | undefined): AdminProviderUsage | undefined {
  if (provider === undefined) return undefined
  return data.usage?.[provider]
}

/** Whether the model is fully on: neither hidden from the picker nor blocked. */
export function modelEnabled(model: ModelCard): boolean {
  return !model.blocked && !model.hidden
}

/** One balance row rendered as a ring ratio plus a unit-aware label. */
export interface BalanceView {
  /** Remaining share for a ring, when the unit defines a total. */
  readonly percent?: number
  /** Unit-aware centre text. */
  readonly text: string
}

/** Format a balance number without trailing zeros. */
function balanceNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/**
 * Render one balance row without assuming every unit is a percentage.
 * @param balance - provider balance row.
 * @returns ring percentage when a ratio exists, and the centre label.
 */
export function balanceView(balance: ProviderCard["balances"][number]): BalanceView {
  const remaining = balance.quotaRemaining
  const total = balance.quotaTotal
  if (remaining === undefined) return { text: "—" }
  if (balance.unit === "percent") {
    const percent = Math.max(0, Math.min(100, remaining))
    return { percent, text: `${String(Math.round(percent))}%` }
  }
  if (balance.unit === "credit") {
    const percent = total !== undefined && total > 0
      ? Math.max(0, Math.min(100, (remaining / total) * 100))
      : undefined
    return {
      ...(percent === undefined ? {} : { percent }),
      text: total === undefined
        ? `${balanceNumber(remaining)} credits`
        : `${balanceNumber(remaining)} / ${balanceNumber(total)}`,
    }
  }
  if (balance.unit === "money") {
    return {
      text: `${balanceNumber(remaining)}${balance.currency === undefined ? "" : ` ${balance.currency}`}`,
    }
  }
  return { text: balanceNumber(remaining) }
}

/** Overlay edit for the single enable switch. */
export function enablePatch(enabled: boolean): { readonly blocked: boolean; readonly hidden: boolean } {
  return { blocked: !enabled, hidden: false }
}
