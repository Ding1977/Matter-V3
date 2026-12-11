/**
 * Materialize route models from the catalog directory plus route intent.
 * Profile entries never carry catalog facts; only credentials, endpoint,
 * protocol, headers, and per-model corrections.
 *
 * @module @dsh/llm-pi-ai/materialize
 */

import type {
  CatalogModel,
  CatalogModelPatch,
  CatalogReasoning,
  LlmModelDirectory,
  ModelModality,
} from "@dsh/llm-catalog-kit"

/** Route intent owned by the provider profile. */
export interface RouteIntent {
  /** Canonical provider id. */
  readonly provider: string
  /** Display-name override for the route. */
  readonly displayName?: string
  /** Protocol override for the route. */
  readonly api?: string
  /** Endpoint override for the route. */
  readonly baseURL?: string
  /** Credential reference; never a plaintext secret. */
  readonly apiKeyEnv?: string
  /** Additional request headers. */
  readonly headers?: Readonly<Record<string, string>>
  /** Route-local model corrections; win over catalog overrides. */
  readonly modelOverrides?: Readonly<Record<string, CatalogModelPatch>>
}

/** One model the adapter can dispatch. */
export interface MaterializedModel {
  /** Catalog model id. */
  readonly id: string
  /** Provider-side request id. */
  readonly upstreamId: string
  /** Wire protocol. */
  readonly api?: string
  /** Endpoint. */
  readonly baseUrl?: string
  /** Context capacity. */
  readonly contextWindow?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Accepted input modalities. */
  readonly input?: readonly ModelModality[]
  /** Reasoning levels. */
  readonly reasoning?: CatalogReasoning
  /** Reference cost, not the effective quote. */
  readonly cost?: CatalogModel["cost"]
  /** Request compatibility switches. */
  readonly compat?: Readonly<Record<string, unknown>>
  /** Which correction layers applied. */
  readonly patchSources: readonly ("catalog" | "profile")[]
}

/** Result of materializing one route. */
export interface MaterializedRoute {
  /** Canonical provider id. */
  readonly provider: string
  /** Dispatchable models. */
  readonly models: readonly MaterializedModel[]
  /** Non-fatal diagnostics for skipped or missing ids. */
  readonly diagnostics: readonly string[]
}

/** Overlay one patch on top of a model. */
function applyPatch(model: CatalogModel, patch: CatalogModelPatch | undefined): CatalogModel {
  if (patch === undefined) return model
  return {
    ...model,
    ...(patch.displayName === undefined ? {} : { displayName: patch.displayName }),
    ...(patch.input === undefined ? {} : { inputModalities: patch.input }),
    ...(patch.contextWindow === undefined ? {} : { contextWindow: patch.contextWindow }),
    ...(patch.maxTokens === undefined ? {} : { maxTokens: patch.maxTokens }),
    ...(patch.reasoningEfforts === undefined
      ? {}
      : {
          reasoning: {
            supported: true,
            efforts: patch.reasoningEfforts,
            defaultEffort: patch.reasoningEfforts[0]?.id,
          },
        }),
    ...(patch.compat === undefined ? {} : { compat: patch.compat }),
  }
}

/** Build one materialized model from catalog facts and intent. */
function materializeModel(
  intent: RouteIntent,
  model: CatalogModel,
  catalogPatch: CatalogModelPatch | undefined,
  profilePatch: CatalogModelPatch | undefined,
): MaterializedModel {
  const patched = applyPatch(applyPatch(model, catalogPatch), profilePatch)
  const patchSources: ("catalog" | "profile")[] = []
  if (catalogPatch !== undefined) patchSources.push("catalog")
  if (profilePatch !== undefined) patchSources.push("profile")
  return {
    id: patched.id,
    upstreamId: patched.upstreamId ?? patched.id,
    ...(intent.api === undefined && patched.api === undefined ? {} : { api: intent.api ?? patched.api }),
    ...(intent.baseURL === undefined && patched.baseUrl === undefined ? {} : { baseUrl: intent.baseURL ?? patched.baseUrl }),
    ...(patched.contextWindow === undefined ? {} : { contextWindow: patched.contextWindow }),
    ...(patched.maxTokens === undefined ? {} : { maxTokens: patched.maxTokens }),
    ...(patched.inputModalities === undefined ? {} : { input: patched.inputModalities }),
    ...(patched.reasoning === undefined ? {} : { reasoning: patched.reasoning }),
    ...(patched.cost === undefined ? {} : { cost: patched.cost }),
    ...(patched.compat === undefined ? {} : { compat: patched.compat }),
    patchSources,
  }
}

/**
 * Materialize one route.
 * @param intent - provider profile route intent.
 * @param directory - catalog directory for the provider.
 * @returns dispatchable models and diagnostics.
 */
export function materializeRoute(intent: RouteIntent, directory: LlmModelDirectory): MaterializedRoute {
  const catalog = directory.catalog(intent.provider)
  const byId = new Map(catalog.map((model) => [model.id, model]))
  const served = directory.served(intent.provider)
  const ids = served === "all" ? catalog.map((model) => model.id) : served
  const blocked = new Set(directory.blocked(intent.provider))
  const catalogOverrides = directory.overrides(intent.provider)
  const diagnostics: string[] = []
  const models: MaterializedModel[] = []
  for (const id of ids) {
    if (blocked.has(id)) continue
    const model = byId.get(id)
    if (model === undefined) {
      diagnostics.push(`served model "${id}" is not in the catalog`)
      continue
    }
    models.push(materializeModel(intent, model, catalogOverrides[id], intent.modelOverrides?.[id]))
  }
  return { provider: intent.provider, models, diagnostics }
}
