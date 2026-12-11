/**
 * Service wiring for one pi-ai route.
 *
 * @module @dsh/llm-pi-ai/plugin
 */

import type { LlmModelDirectory } from "@dsh/llm-catalog-kit"
import { createPiAiRouteAdapter, type PiAiExecutionModule, type PiAiRouteAdapter } from "./execution.ts"
import type { RouteIntent } from "./materialize.ts"

/** Plugin name. */
export const name = "llm-pi-ai"

/** Options accepted by the pi-ai route plugin. */
export interface PiAiPluginOptions {
  /** Route intent from the provider profile. */
  readonly intent: RouteIntent
  /** Catalog directory for the provider. */
  readonly directory: LlmModelDirectory
  /** Installed pi-ai providers module. */
  readonly module: PiAiExecutionModule
}

/** Minimal service context. */
export interface PiAiPluginContext {
  /** Publish the materialized route adapter. */
  provide(key: "llmPiAiRoute", value: PiAiRouteAdapter): void
}

/** Create the route adapter and publish `ctx.llmPiAiRoute`. */
export function apply(ctx: PiAiPluginContext, options: PiAiPluginOptions): PiAiRouteAdapter {
  const adapter = createPiAiRouteAdapter(options.intent, options.directory, options.module)
  ctx.provide("llmPiAiRoute", adapter)
  return adapter
}
