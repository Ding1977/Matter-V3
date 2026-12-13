/**
 * Service wiring for the catalog bus. The context is structural; a Cordis
 * context with a `provide` method satisfies it, and tests use a small double.
 *
 * @module @matter/llm-catalog/plugin
 */

import { LlmEventBus } from "@matter/llm-catalog-kit"
import { LlmCatalogBus } from "./bus.ts"
import type { CatalogStore } from "./store.ts"

/** Plugin name. */
export const name = "llm-catalog"

/** Options accepted by the catalog plugin. */
export interface CatalogPluginOptions {
  /** Durable or in-memory store. */
  readonly store: CatalogStore
  /** Clock. */
  readonly now?: () => Date
  /** Shared event bus. */
  readonly events?: LlmEventBus
}

/** Minimal service context. */
export interface CatalogPluginContext {
  /** Publish one service under a key. */
  provide(key: "llmCatalog", value: LlmCatalogBus): void
}

/** Create the bus and publish `ctx.llmCatalog`. */
export function apply(ctx: CatalogPluginContext, options: CatalogPluginOptions): LlmCatalogBus {
  const bus = new LlmCatalogBus(options.store, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.events === undefined ? {} : { events: options.events }),
  })
  ctx.provide("llmCatalog", bus)
  return bus
}
