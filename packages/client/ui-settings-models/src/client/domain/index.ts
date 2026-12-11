/**
 * Pure page state and selectors for the Models settings section.
 *
 * @module @dsh/ui-settings-models/client/domain
 */

import type { ModelCard, ProviderCard } from "@dsh/llm-controller"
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

/** Build the initial page state. */
export function initialPageState(data: ModelsSectionData, initialProvider?: string): ModelsPageState {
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

/** Choose the initial provider when the state has none. */
export function ensureSelection(data: ModelsSectionData, state: ModelsPageState): ModelsPageState {
  if (state.selectedProvider !== undefined) return state
  const first = data.providers[0]?.provider
  return first === undefined ? state : selectProvider(state, first)
}

/** Whether the model is fully on: neither hidden from the picker nor blocked. */
export function modelEnabled(model: ModelCard): boolean {
  return !model.blocked && !model.hidden
}

/** Overlay edit for the single enable switch. */
export function enablePatch(enabled: boolean): { readonly blocked: boolean; readonly hidden: boolean } {
  return { blocked: !enabled, hidden: false }
}
