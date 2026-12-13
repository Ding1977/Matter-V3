/**
 * Host plugin entry for the Trae route.
 *
 * Registration, preflight, shadow/live behavior, and disposal stay in
 * `@matter/llm-agent`; this plugin supplies the Trae upstream and route.
 *
 * @module @matter/llm-agent-trae/plugin
 */

import { apply as applyAgent, type AgentMode, type LlmAgentPluginContext } from "@matter/llm-agent"
import { createTraeUpstream, TRAE_ROUTE, type TraeOptions } from "./upstream.ts"

/** Plugin name. */
export const name = "llm-agent-trae"

/** Services required before this plugin may use `ctx.llm`. */
export const inject = ["llm"] as const

/** Options accepted by the Trae host plugin. */
export interface TraePluginOptions extends TraeOptions {
  /** `shadow` observes; `live` registers the route. */
  readonly mode?: AgentMode
}

/**
 * Register the Trae agent route with the host.
 * @param ctx - host context.
 * @param options - home, database, endpoints, and mode overrides.
 */
export async function apply(
  ctx: LlmAgentPluginContext,
  options: TraePluginOptions = {},
): Promise<void> {
  await applyAgent(ctx, {
    routes: [TRAE_ROUTE],
    upstreams: [createTraeUpstream(options)],
    mode: options.mode ?? "live",
  })
}
