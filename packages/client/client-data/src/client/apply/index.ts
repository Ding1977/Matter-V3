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
   * Legacy string-dispatch entry; newer DSH hosts expose mounted namespaces
   * instead and have no `.call` method.
   */
  call?(method: string, args?: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Mounted Remote namespace objects, for example `gateway.matterIssues`. */
  readonly [namespace: string]: unknown
}

/** Minimal client context surface this plugin uses. */
export interface DataClientContext {
  /** Remote gateway supplied by the desktop shell. */
  readonly remote?: RemoteGateway
  /** Resolve a mounted Remote namespace such as `remote.matterIssues`. */
  get?(name: string): unknown
  /** Publish a service for later plugins. */
  provide?(name: "matterData", value: MatterClient): void
}

/** Service name pages resolve to reach the cache. */
export const MATTER_DATA_SERVICE = "matterData"

/**
 * Unwrap one generated Remote method result envelope. Methods return
 * `{ ok: true, value }` or `{ ok: false, error }`; plain values pass through.
 * @param value - raw method return value.
 * @returns the unwrapped value.
 */
function unwrapRemoteResult(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("ok" in value)) return value
  const result = value as { readonly ok?: unknown; readonly value?: unknown; readonly error?: unknown }
  if (result.ok === true) return result.value
  if (result.ok === false) {
    throw result.error ?? new Error("matter client data: remote call failed")
  }
  return value
}

/**
 * Build the transport over the Remote gateway. Prefer the legacy `call`
 * entry when present; otherwise resolve the mounted `namespace/method` on the
 * gateway (or through `ctx.get("remote.<namespace>")`). Every generated Matter
 * Remote method takes zero or one named argument.
 * @param gateway - the shell's Remote gateway.
 * @param get - optional service resolver for mounted namespaces.
 * @returns the transport the cache reads through.
 */
function transportOf(
  gateway: RemoteGateway,
  get?: (name: string) => unknown,
): MatterTransport {
  const legacyCall = gateway.call
  return {
    async call(method, args) {
      const slash = method.indexOf("/")
      if (slash <= 0 || slash === method.length - 1) {
        throw new Error(`matter client data: invalid Remote method ${method}`)
      }
      const namespaceName = method.slice(0, slash)
      const methodName = method.slice(slash + 1)
      let namespace: unknown
      try {
        namespace = get?.(`remote.${namespaceName}`) ?? gateway[namespaceName]
      } catch {
        namespace = gateway[namespaceName]
      }
      const invoke = typeof namespace === "object" && namespace !== null
        ? (namespace as Record<string, unknown>)[methodName]
        : undefined
      if (typeof invoke === "function") {
        const positional = args === undefined ? [] : Object.values(args)
        // Mounted namespace methods enforce their declared argument count even when a
        // parameter accepts undefined, so fill trailing optional parameters explicitly.
        const declared = parameterCountOf(namespace, methodName)
        const arity = Math.max(declared, (invoke as (...input: unknown[]) => unknown).length)
        while (positional.length < arity) positional.push(undefined)
        const raw = await (invoke as (...input: unknown[]) => Promise<unknown>)(...positional)
        return unwrapRemoteResult(raw)
      }
      if (typeof legacyCall === "function") {
        return unwrapRemoteResult(await legacyCall.call(gateway, method, args as Record<string, unknown>))
      }
      if (typeof namespace !== "object" || namespace === null) {
        throw new Error(`${namespaceName} Remote namespace is unavailable`)
      }
      throw new Error(`${method} Remote method is unavailable`)
    },
  }
}

/** Declared parameter count of one mounted namespace method, when exposed by the gateway. */
function parameterCountOf(namespace: unknown, methodName: string): number {
  const methods = (namespace as { readonly methods?: Map<string, unknown> }).methods
  if (methods === undefined || typeof methods.get !== "function") return 0
  const record = methods.get(methodName) as
    | {
        readonly direct?: { readonly descriptor?: { readonly parameters?: readonly unknown[] } }
        readonly scoped?: { readonly descriptor?: { readonly parameters?: readonly unknown[] } }
      }
    | undefined
  const descriptor = record?.direct?.descriptor ?? record?.scoped?.descriptor
  const parameters = descriptor?.parameters
  return Array.isArray(parameters) ? parameters.length : 0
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
    : transportOf(gateway, ctx.get === undefined ? undefined : (name) => ctx.get?.(name)))
  ctx.provide?.(MATTER_DATA_SERVICE, client)
  return client
}
