/**
 * One host entry for every agent upstream.
 *
 * Vendor plugins each publish `llmAgent`; mounting several of them directly
 * would provide the same service key more than once. This package owns the
 * single service and adds each selected route to one registry.
 *
 * @module @matter/llm-agent-host
 */

import { apply as applyAgent, type AgentMode, type LlmAgentPluginContext } from "@matter/llm-agent"
import { WORKBUDDY_CREDENTIAL_REFS } from "@matter/llm-agent-workbuddy"
import { createQoderUpstream, QODER_ROUTE, type QoderOptions } from "@matter/llm-agent-qoder"
import { createTraeUpstream, TRAE_ROUTE, type TraeOptions } from "@matter/llm-agent-trae"
import { createWorkBuddyUpstream, WORKBUDDY_ROUTE, type WorkBuddyOptions } from "@matter/llm-agent-workbuddy"

/** Plugin name. */
export const name = "llm-agent-host"

/** Services required before this plugin may use `ctx.llm`. */
export const inject = ["llm"] as const

/** Host composition options. */
export interface AgentHostOptions {
  /** Qoder options, or `false` to skip Qoder. */
  readonly qoder?: QoderOptions | false
  /** Trae options, or `false` to skip Trae. */
  readonly trae?: TraeOptions | false
  /** WorkBuddy options, or `false` to skip WorkBuddy. */
  readonly workbuddy?: WorkBuddyOptions | false
  /** `shadow` observes; `live` registers routes. */
  readonly mode?: AgentMode
}

/**
 * Compose the selected agent upstreams into one registry.
 * @param ctx - host context.
 * @param options - per-vendor options and mode.
 */
export async function apply(
  ctx: LlmAgentPluginContext,
  options: AgentHostOptions = {},
): Promise<void> {
  const routes = []
  const upstreams = []
  if (options.qoder !== false) {
    routes.push(QODER_ROUTE)
    upstreams.push(createQoderUpstream(options.qoder ?? {}))
  }
  if (options.trae !== false) {
    routes.push(TRAE_ROUTE)
    upstreams.push(createTraeUpstream(options.trae ?? {}))
  }
  if (options.workbuddy !== false) {
    routes.push(WORKBUDDY_ROUTE)
    const workbuddy = options.workbuddy ?? {}
    upstreams.push(createWorkBuddyUpstream({
      ...workbuddy,
      ...(workbuddy.apiKey === undefined && workbuddy.resolveCredential === undefined
        ? { resolveCredential: () => resolveWorkBuddyCredential(ctx) }
        : {}),
    }))
  }
  if (routes.length === 0) return
  await applyAgent(ctx, {
    routes,
    upstreams,
    mode: options.mode ?? "live",
  })
}

interface CredentialServiceLike {
  resolve(ref: string): Promise<{ readonly value?: string } | undefined> | { readonly value?: string } | undefined
}

/**
 * Resolve the WorkBuddy engine key from the DSH credentials seam so the key
 * does not have to be present in the Desktop process environment.
 * @param ctx - Host context that may publish `credentials`.
 * @returns the first stored key value, or undefined when none is stored.
 */
async function resolveWorkBuddyCredential(ctx: unknown): Promise<string | undefined> {
  const read = ctx as { get?(name: string): unknown }
  const credentials = read.get?.("credentials") as CredentialServiceLike | undefined
  if (credentials === undefined) return undefined
  for (const ref of WORKBUDDY_CREDENTIAL_REFS) {
    try {
      const resolved = await credentials.resolve(ref)
      if (resolved?.value !== undefined && resolved.value.trim() !== "") return resolved.value.trim()
    } catch {
      // Try the next reference; a failed lookup must not block the adapter's env fallback.
    }
  }
  return undefined
}
