/**
 * Client plugin body: publishes one cache over the Host's Remote gateway.
 *
 * The cache itself is transport-agnostic; this file only supplies the transport
 * and decides what a page gets. Registering the service here rather than in an
 * effect keeps it available to every page plugin that applies after this one.
 *
 * @module @matter/client-data/client/apply
 */

import type { MatterClient, MatterTransport } from "../contract/index.ts"
import { createMatterClient } from "../domain/cache.ts"

/** Client services required by this plugin. */
export const inject = ["remote"] as const

/** Minimal shape of the client Remote gateway. */
export interface RemoteGateway {
  /**
   * Call one Remote method by its `namespace/method` name.
   * @param method - the method name.
   * @param args - its named arguments.
   * @returns the result, or a rejection carrying the Remote error code.
   */
  call(method: string, args?: Readonly<Record<string, unknown>>): Promise<unknown>
}

/** Minimal client context surface this plugin uses. */
export interface DataClientContext {
  /** Remote gateway supplied by the desktop shell. */
  readonly remote?: RemoteGateway
  /** Publish a service for later plugins. */
  provide?(name: "matterData", value: MatterClient): void
}

/** Service name pages resolve to reach the cache. */
export const MATTER_DATA_SERVICE = "matterData"

/**
 * Build the transport over the gateway.
 * @param gateway - the shell's Remote gateway.
 * @returns the transport the cache reads through.
 */
function transportOf(gateway: RemoteGateway): MatterTransport {
  return {
    call: (method, args) => gateway.call(method, args),
  }
}

/**
 * Publish the Matter cache.
 * @param ctx - client root context carrying the Remote gateway.
 * @returns the cache, so a caller without `provide` can hold it directly.
 */
export function apply(ctx: DataClientContext): MatterClient {
  const gateway = ctx.remote
  const client = createMatterClient(gateway === undefined
    ? { call: () => Promise.reject(new Error("matter client data: no Remote gateway")) }
    : transportOf(gateway))
  ctx.provide?.(MATTER_DATA_SERVICE, client)
  return client
}
