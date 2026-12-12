/**
 * Client contract for the Models settings section. The host assembly supplies
 * a source; the section never reaches into host services directly.
 *
 * @module @dsh/ui-settings-models/client/contract
 */

import type { LlmDashboard, ModelCard, ProviderCard } from "@dsh/llm-controller"

/** One overlay edit the client may send. */
export interface ModelOverlayEdit {
  /** Hide from the picker. */
  readonly hidden?: boolean
  /** Reject execution. */
  readonly blocked?: boolean
  /** Display alias; empty string clears it. */
  readonly alias?: string
}

/** Write actions the section may invoke. */
export interface ModelsSectionActions {
  /** Soft-enable or disable a provider. */
  setProviderEnabled(provider: string, enabled: boolean): Promise<void>
  /** Enable or disable every model of one provider in one transaction. */
  setModelsEnabled?(provider: string, enabled: boolean): Promise<void>
  /** Re-read the upstream model listing. */
  refreshCatalog?(provider: string): Promise<void>
  /** Merge one model overlay edit. */
  patchOverlay(provider: string, model: string, edit: ModelOverlayEdit): Promise<void>
  /** Recompute served ids for one provider. */
  applyServing(provider?: string): Promise<void>
  /** Refresh upstream balances. */
  refreshBalances(): Promise<void>
}

/** One page snapshot. */
export interface ModelsSectionData {
  /** Provider cards. */
  readonly providers: readonly ProviderCard[]
  /** Model rows. */
  readonly models: readonly ModelCard[]
  /** Dashboard with usage and price state. */
  readonly dashboard?: LlmDashboard
  /** Locally recorded upstream usage observations. */
  readonly usageHistory?: readonly { readonly at: string; readonly used: number }[]
  /** Upstream daily usage rows. */
  readonly usageDays?: readonly { readonly date: string; readonly costUsd: number; readonly tokens: number; readonly requests: number }[]
  /** Provider that supplied {@link usageDays}, when known. */
  readonly usageProvider?: string
}

/** Data and write seam owned by the assembly. */
export interface ModelsSectionSource {
  /** Load one snapshot. */
  load(): Promise<ModelsSectionData>
  /** Optional write actions; read-only when absent. */
  readonly actions?: ModelsSectionActions
}

/** Translation function. */
export type Translate = (key: string, vars?: Readonly<Record<string, string | number>>) => string

/** Props injected into the section component. */
export interface ModelsSectionProps {
  /** Data source. */
  readonly source: ModelsSectionSource
  /** Translator bound to `settings.models`. */
  readonly t: Translate
  /** Initial provider selection. */
  readonly initialProvider?: string
}
