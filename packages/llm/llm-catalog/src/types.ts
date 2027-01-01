/**
 * Catalog state rows and read views. Facts come from {@link CatalogModel};
 * intent lives in provider state and overlay rows.
 *
 * @module @matter/llm-catalog/types
 */

import type {
  CatalogCost,
  CatalogModel,
  CatalogModelOffer,
  CatalogModelPatch,
  CatalogProviderFacts,
  CatalogReasoning,
  CatalogSourceId,
  ModelModality,
} from "@matter/llm-catalog-kit"

/** Discovery lifecycle for one model. */
export type ModelStatus = "new" | "known" | "gone"

/** How a provider decides which catalog models it serves. */
export type ServingMode = "all" | "subset"

/** Provider-level intent and mirrored catalog facts. */
export interface ProviderState {
  /** Canonical provider id. */
  readonly provider: string
  /** Soft disable; does not delete configuration. */
  readonly enabled: boolean
  /** Display-name override. */
  readonly alias?: string
  /** Whether the provider still exists upstream. */
  readonly inCatalog: boolean
  /** Latest source version observed for the provider. */
  readonly catalogVersion?: string
  /** Last successful sync. */
  readonly lastSyncedAt?: string
  /** Last failure; cleared by a successful sync. */
  readonly lastError?: string
  /** How the provider selects served models. */
  readonly servingMode: ServingMode
  /** Explicit allowlist used when {@link servingMode} is `subset`. */
  readonly allowlist?: readonly string[]
}

/** Upstream fact snapshot plus lifecycle and serving flags for one model. */
export interface ModelState {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Lifecycle status. */
  readonly status: ModelStatus
  /** Highest-priority source that supplied the current facts. */
  readonly source: CatalogSourceId
  /** First observation. */
  readonly firstSeenAt: string
  /** Latest observation. */
  readonly lastSeenAt: string
  /** Stable digest of the facts. */
  readonly factsHash: string
  /** Last normalized facts observed for this model. */
  readonly facts: CatalogModel
  /** Whether the model is still in the upstream catalog. */
  readonly inCatalog: boolean
  /** Whether the adapter may execute it. */
  readonly served: boolean
  /** Consecutive syncs in which the model was absent. */
  readonly misses: number
  /** Catalog version applied to the serving projection. */
  readonly appliedVersion?: string
}

/** Human intent for one model. Never overwritten by sync. */
export interface CatalogOverlay {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Hide from the picker; execution is still allowed. */
  readonly hidden: boolean
  /** Reject execution. */
  readonly blocked: boolean
  /** Display-name override. */
  readonly alias?: string
  /** Pin to the top of the picker. */
  readonly pinned?: boolean
  /** Free-form note. */
  readonly note?: string
  /** Capability corrections applied on top of upstream facts. */
  readonly patch?: CatalogModelPatch
}

/** Partial overlay edit; an omitted field keeps its current value. */
export interface CatalogOverlayPatch {
  /** Hide or show the model. */
  readonly hidden?: boolean
  /** Block or unblock execution. */
  readonly blocked?: boolean
  /** Set or clear the display alias. */
  readonly alias?: string
  /** Pin or unpin. */
  readonly pinned?: boolean
  /** Set or clear the note. */
  readonly note?: string
  /** Set or clear capability corrections. */
  readonly patch?: CatalogModelPatch
}

/** Last observation of one source for one provider. */
export interface SourceState {
  /** Canonical provider id. */
  readonly provider: string
  /** Source identity. */
  readonly source: CatalogSourceId
  /** Source content version. */
  readonly version: string
  /** When the source was observed. */
  readonly observedAt: string
  /** Failure message, when the latest attempt failed. */
  readonly lastError?: string
}

/** One source's result in a sync. */
export interface SourceSyncStatus {
  /** Source identity. */
  readonly source: CatalogSourceId
  /** Whether the source applies to this provider. */
  readonly applicable: boolean
  /** Whether the source succeeded. */
  readonly ok: boolean
  /** Source version, when successful. */
  readonly version?: string
  /** Failure message, when unsuccessful. */
  readonly error?: string
}

/** Result of one provider sync. */
export interface CatalogSyncResult {
  /** Whether at least one source succeeded. */
  readonly ok: boolean
  /** Provider that was synced. */
  readonly provider: string
  /** Newly observed models. */
  readonly created: number
  /** Models whose facts changed. */
  readonly updated: number
  /** Models confirmed gone this round. */
  readonly gone: number
  /** Merged catalog version, when successful. */
  readonly version?: string
  /** Per-source status. */
  readonly sources: readonly SourceSyncStatus[]
  /** Diagnostics that are not source failures. */
  readonly warning?: string
  /** Whether a fresh previous observation made this call skip every source. */
  readonly skipped?: boolean
}

/** One model row for selectors, settings, and accounting joins. */
export interface ModelRow {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Upstream request id when it differs. */
  readonly upstreamId?: string
  /** Upstream name. */
  readonly name: string
  /** Short display name, including any overlay alias. */
  readonly displayName: string
  /** Display badge derived from facts; never written back to the catalog. */
  readonly badge?: CatalogModel["badge"]
  /** Upstream description. */
  readonly description?: string
  /** Model family. */
  readonly family?: string
  /** What the model produces. */
  readonly type: CatalogModel["type"]
  /** Release date. */
  readonly releaseDate?: string
  /** Wire protocol. */
  readonly api?: string
  /** Endpoint. */
  readonly baseUrl?: string
  /** Context capacity. */
  readonly contextWindow?: number
  /** Input capacity. */
  readonly inputLimit?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Accepted input modalities. */
  readonly inputModalities?: readonly ModelModality[]
  /** Produced output modalities. */
  readonly outputModalities?: readonly ModelModality[]
  /** Tool-call support. */
  readonly toolCall?: boolean
  /** Freeform tool input support. */
  readonly freeformInput?: boolean
  /** Reasoning levels. */
  readonly reasoning?: CatalogReasoning
  /** Upstream reference cost. */
  readonly referenceCost?: CatalogCost
  /** Commercial offer facts from the upstream source. */
  readonly offer?: CatalogModelOffer
  /** Lifecycle status. */
  readonly status: ModelStatus
  /** Source that supplied the facts. */
  readonly source: CatalogSourceId
  /** Facts digest. */
  readonly factsHash: string
  /** Whether the provider is enabled. */
  readonly providerEnabled: boolean
  /** Whether the provider still exists upstream. */
  readonly providerInCatalog: boolean
  /** Whether the model is in the upstream catalog. */
  readonly inCatalog: boolean
  /** Whether the adapter may execute the model. */
  readonly served: boolean
  /** Whether the picker may show the model. */
  readonly selectable: boolean
  /** Hidden from the picker. */
  readonly hidden: boolean
  /** Execution blocked. */
  readonly blocked: boolean
  /** Pinned to the top of the picker. */
  readonly pinned: boolean
  /** Free-form note. */
  readonly note?: string
  /** Capability corrections. */
  readonly patch?: CatalogModelPatch
}

/** Provider card for settings and diagnostics. */
export interface ProviderView {
  /** Canonical provider id. */
  readonly provider: string
  /** Display name after alias preference. */
  readonly displayName: string
  /** Soft-disable state. */
  readonly enabled: boolean
  /** Whether the provider still exists upstream. */
  readonly inCatalog: boolean
  /** Optional provider facts from the catalog. */
  readonly facts?: CatalogProviderFacts
  /** Latest catalog version. */
  readonly catalogVersion?: string
  /** Last successful sync. */
  readonly lastSyncedAt?: string
  /** Last failure. */
  readonly lastError?: string
  /** Serving mode. */
  readonly servingMode: ServingMode
  /** Explicit allowlist when the mode is `subset`. */
  readonly allowlist?: readonly string[]
  /** Number of catalog models. */
  readonly modelCount: number
  /** Number of selectable models. */
  readonly selectableCount: number
}

/** Selector projection, grouped by provider. */
export interface SelectableOverview {
  /** Providers in catalog order. */
  readonly providers: readonly { readonly provider: string; readonly displayName: string; readonly models: readonly ModelRow[] }[]
  /** Total selectable models. */
  readonly total: number
}

/** Serving result written back to the catalog. */
export interface ServingRecord {
  /** Canonical provider id. */
  readonly provider: string
  /** Served model ids. */
  readonly ids: readonly string[]
  /** Catalog version the projection applied. */
  readonly appliedVersion?: string
}
