/**
 * Service wiring for the LLM read facade.
 *
 * @module @matter/llm-controller/plugin
 */

import type { LlmAccounting } from "@matter/llm-accounting"
import type { LlmCatalogBus } from "@matter/llm-catalog"
import { LlmController } from "./controller.ts"

/** Plugin name. */
export const name = "llm-controller"

/** Options accepted by the read facade plugin. */
export interface ControllerPluginOptions {
  /** Catalog bus. */
  readonly catalog: LlmCatalogBus
  /** Accounting facade. */
  readonly accounting: LlmAccounting
  /** Clock. */
  readonly now?: () => Date
}

/** Minimal service context. */
export interface ControllerPluginContext {
  /** Publish the read facade. */
  provide(key: "llmAdmin", value: LlmController): void
}

/** Create the read facade and publish `ctx.llmAdmin`. */
export function apply(ctx: ControllerPluginContext, options: ControllerPluginOptions): LlmController {
  const controller = new LlmController(options.catalog, options.accounting, {
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  ctx.provide("llmAdmin", controller)
  return controller
}
