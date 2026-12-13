/**
 * Host plugin entry for the Qoder route.
 *
 * The plugin delegates registration, preflight, and disposal to
 * `@matter/llm-agent`; it only supplies the Qoder upstream and route.
 *
 * @module @matter/llm-agent-qoder/plugin
 */

import {
  apply as applyAgent,
  type AgentMode,
  type LlmAgentPluginContext,
} from "@matter/llm-agent"
import { createQoderUpstream, QODER_ROUTE, type QoderOptions } from "./upstream.ts"

/** Plugin name. */
export const name = "llm-agent-qoder"

/** Services required before this plugin may use `ctx.llm`. */
export const inject = ["llm"] as const

/** Options accepted by the Qoder host plugin. */
export interface QoderPluginOptions extends QoderOptions {
  /** `shadow` observes; `live` registers the route. */
  readonly mode?: AgentMode
}

/**
 * Register the Qoder agent route with the host.
 * @param ctx - host context.
 * @param options - site, endpoints, fetch, and mode overrides.
 */
export async function apply(
  ctx: LlmAgentPluginContext,
  options: QoderPluginOptions = {},
): Promise<void> {
  await applyAgent(ctx, {
    routes: [QODER_ROUTE],
    upstreams: [createQoderUpstream(options)],
    mode: options.mode ?? "live",
  })
}
