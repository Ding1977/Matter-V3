/**
 * Pure serving projection. `catalog ⊇ served ⊇ selectable`; hidden only
 * changes the picker, blocked changes execution.
 *
 * @module @matter/llm-serving/plan
 */

/** Discovery lifecycle for one model. */
export type ServingModelStatus = "new" | "known" | "gone"

/** How a provider selects served models. */
export type ServingMode = "all" | "subset"

/** One model's serving-relevant flags. */
export interface ServingModel {
  /** Catalog model id. */
  readonly model: string
  /** Lifecycle status. */
  readonly status: ServingModelStatus
  /** Whether the model is still upstream. */
  readonly inCatalog: boolean
  /** Whether the picker hides it. */
  readonly hidden: boolean
  /** Whether execution is blocked. */
  readonly blocked: boolean
}

/** Inputs to one provider's serving plan. */
export interface ServingInput {
  /** Provider soft-disable gate. */
  readonly providerEnabled: boolean
  /** How the provider selects served models. */
  readonly mode: ServingMode
  /** Explicit allowlist when `mode` is `subset`. */
  readonly allowlist?: readonly string[]
  /** Model flags. */
  readonly models: readonly ServingModel[]
}

/** One provider's computed serving projection. */
export interface ServingPlan {
  /** Models still in the upstream catalog. */
  readonly catalogIds: readonly string[]
  /** Models the adapter may execute. */
  readonly servedIds: readonly string[]
  /** Models rejected at execution. */
  readonly blockedIds: readonly string[]
  /** Models hidden from the picker. */
  readonly hiddenIds: readonly string[]
  /** Models the picker may show. */
  readonly selectableIds: readonly string[]
}

/**
 * Compute the serving projection.
 * @param input - provider flags, serving mode, and model flags.
 * @returns the four id sets.
 */
export function planServing(input: ServingInput): ServingPlan {
  const catalog = input.models.filter((model) => model.inCatalog && model.status !== "gone")
  const catalogIds = catalog.map((model) => model.model)
  const selected = input.mode === "subset"
    ? catalog.filter((model) => (input.allowlist ?? []).includes(model.model))
    : catalog
  const blockedIds = selected.filter((model) => model.blocked).map((model) => model.model)
  const hiddenIds = selected.filter((model) => model.hidden).map((model) => model.model)
  const servedIds = selected.filter((model) => !model.blocked).map((model) => model.model)
  const selectableIds = input.providerEnabled
    ? selected
      .filter((model) => !model.blocked && !model.hidden && model.status === "known")
      .map((model) => model.model)
    : []
  return { catalogIds, servedIds, blockedIds, hiddenIds, selectableIds }
}

/** Apply a plan back to model rows, returning new rows. */
export function applyServingPlan<T extends ServingModel>(
  models: readonly T[],
  plan: ServingPlan,
): readonly (T & { served: boolean; selectable: boolean })[] {
  const served = new Set(plan.servedIds)
  const selectable = new Set(plan.selectableIds)
  return models.map((model) => ({
    ...model,
    served: served.has(model.model),
    selectable: selectable.has(model.model),
  }))
}
