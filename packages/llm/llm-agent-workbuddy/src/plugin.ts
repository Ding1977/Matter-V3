/**
 * Host plugin entry for the WorkBuddy route.
 *
 * @module @matter/llm-agent-workbuddy/plugin
 */

import { apply as applyAgent, type AgentMode, type LlmAgentPluginContext } from "@matter/llm-agent"
import { createWorkBuddyUpstream, WORKBUDDY_ROUTE, type WorkBuddyOptions } from "./upstream.ts"

/** Plugin name. */
export const name = "llm-agent-workbuddy"

/** Services required before this plugin may use `ctx.llm`. */
export const inject = ["llm"] as const

/** Options accepted by the WorkBuddy host plugin. */
export interface WorkBuddyPluginOptions extends WorkBuddyOptions {
  /** `shadow` observes; `live` registers the route. */
  readonly mode?: AgentMode
}

/**
 * Register the WorkBuddy agent route with the host.
 * @param ctx - host context.
 * @param options - credential, catalog, endpoint, and mode overrides.
 */
export async function apply(
  ctx: LlmAgentPluginContext,
  options: WorkBuddyPluginOptions = {},
): Promise<void> {
  await applyAgent(ctx, {
    routes: [WORKBUDDY_ROUTE],
    upstreams: [createWorkBuddyUpstream(options)],
    mode: options.mode ?? "live",
  })
}
