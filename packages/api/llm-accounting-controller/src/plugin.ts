/**
 * Service wiring for the LLM write facade.
 *
 * @module @matter/llm-accounting-controller/plugin
 */

import type { LlmAccounting } from "@matter/llm-accounting"
import type { LlmCatalogBus } from "@matter/llm-catalog"
import { LlmAccountingController } from "./controller.ts"

/** Plugin name. */
export const name = "llm-accounting-controller"

/** Options accepted by the write facade plugin. */
export interface WriteControllerPluginOptions {
  /** Catalog bus. */
  readonly catalog: LlmCatalogBus
  /** Accounting facade. */
  readonly accounting: LlmAccounting
}

/** Minimal service context. */
export interface WriteControllerPluginContext {
  /** Publish the write facade. */
  provide(key: "llmAccount", value: LlmAccountingController): void
}

/** Create the write facade and publish `ctx.llmAccount`. */
export function apply(ctx: WriteControllerPluginContext, options: WriteControllerPluginOptions): LlmAccountingController {
  const controller = new LlmAccountingController(options.catalog, options.accounting)
  ctx.provide("llmAccount", controller)
  return controller
}
