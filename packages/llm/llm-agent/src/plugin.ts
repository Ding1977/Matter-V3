/**
 * Plugin entry that wires agent upstreams into one `LlmRuntime`.
 *
 * The plugin publishes `ctx.llmAgent` before preflight, registers live
 * adapters after preflight, and disposes every registration with the host
 * fiber. `shadow` mode keeps the service and diagnostics but registers no
 * adapter.
 *
 * @module @matter/llm-agent/plugin
 */

import type { AgentUpstream } from "./contract.ts"
import type { AgentDiagnosticSink } from "./diagnostics.ts"
import { AgentRegistry, type AgentLlm, type AgentMode, type AgentRouteDescriptor } from "./registry.ts"
import { LlmAgentService } from "./service.ts"
import type { AttachmentStore } from "@deepseek-ai/dsh-attachment"

/** Plugin name. */
export const name = "llm-agent"

/** Services required before this plugin may use `ctx.llm`. */
export const inject = ["llm"] as const

/** Options accepted by the agent plugin. */
export interface LlmAgentPluginOptions {
  /** LLM runtime; defaults to `ctx.llm`. */
  readonly llm?: AgentLlm
  /** Routes the host wants to expose. */
  readonly routes: readonly AgentRouteDescriptor[]
  /** Vendor upstreams keyed by `id`. */
  readonly upstreams: readonly AgentUpstream[]
  /** Shadow observes; live registers adapters. */
  readonly mode: AgentMode
  /** Clock for credential expiry. */
  readonly now?: () => Date
  /** Attachment service that owns request image bytes; defaults to `ctx.attachments`. */
  readonly attachments?: AttachmentStore
  /** Shared diagnostic sink. */
  readonly diagnostics?: AgentDiagnosticSink
}

/** Minimal service context used by the plugin. */
export interface LlmAgentPluginContext {
  /** LLM runtime mounted by the host. */
  readonly llm?: AgentLlm
  /**
   * Read one mounted service without declaring it as a hard dependency.
   *
   * A plain property read (`ctx.attachments`) throws in Cordis when the
   * service is not listed in `inject`; `get` returns `undefined` instead, so
   * the attachment service stays optional.
   */
  get?(name: "attachments"): unknown
  /** Register an effect body that returns its disposer with the host fiber. */
  effect?(effect: () => () => void): void
  /** Publish one service under a key. */
  provide?(key: "llmAgent", value: LlmAgentService): void
}

/**
 * Create the registry, publish the service, and await registration preflight.
 * @param ctx - host context.
 * @param options - routes, upstreams, mode, and clock.
 */
export async function apply(
  ctx: LlmAgentPluginContext,
  options: LlmAgentPluginOptions,
): Promise<void> {
  const llm = options.llm ?? ctx.llm
  if (llm === undefined) throw new Error("llm-agent plugin needs ctx.llm")
  const attachments = options.attachments ?? readAttachments(ctx)
  const registry = new AgentRegistry({
    llm,
    routes: options.routes,
    upstreams: options.upstreams,
    mode: options.mode,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(attachments === undefined ? {} : { attachments }),
    ...(options.diagnostics === undefined ? {} : { diagnostics: options.diagnostics }),
  })
  const service = new LlmAgentService({
    registry,
    routes: options.routes,
    upstreams: options.upstreams,
  })
  ctx.effect?.(() => () => registry.dispose())
  await registry.start()
  ctx.provide?.("llmAgent", service)
}

/** Read the optional attachment service without declaring it a hard dependency. */
function readAttachments(ctx: LlmAgentPluginContext): AttachmentStore | undefined {
  return ctx.get?.("attachments") as AttachmentStore | undefined
}
