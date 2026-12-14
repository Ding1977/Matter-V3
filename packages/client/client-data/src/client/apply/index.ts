/**
 * Client plugin body: publishes one cache over the generated Matter Remote
 * namespaces installed by the shell.
 *
 * The cache itself is transport-agnostic; this file owns mounting the generated
 * contributions and invoking the installed namespace methods. Registering the
 * service here rather than in an effect keeps it available to every page
 * plugin that applies after this one.
 *
 * @module @matter/client-data/client/apply
 */

import TYPERT_DOCUMENT from "@matter/document-controller/remote"
import TYPERT_ISSUE from "@matter/issue-controller/remote"
import TYPERT_PROJECT from "@matter/project-controller/remote"
import type { MatterClient, MatterTransport } from "../contract/index.ts"
import { createMatterClient } from "../domain/cache.ts"

/** Client services required by this plugin. */
export const inject = ["remote"] as const

/** Minimal shape of the client Remote gateway. */
export interface RemoteGateway {
  /**
   * Mount one generated Host-for-Client contribution in the caller's fiber.
   * @param contribution - explicitly selected Remote package artifact.
   * @returns after namespace services and concrete methods are ready.
   */
  $mount(contribution: unknown): Promise<unknown>
}

/** Minimal client context surface this plugin uses. */
export interface DataClientContext {
  /** Remote gateway supplied by the desktop shell. */
  readonly remote?: RemoteGateway
  /** Read one mounted Remote namespace, for example `remote.matterIssues`. */
  get?(name: string): unknown
  /** Publish a service for later plugins. */
  provide?(name: "matterData", value: MatterClient): void
}

/** Service name pages resolve to reach the cache. */
export const MATTER_DATA_SERVICE = "matterData"

/** One generated namespace method's Remote outcome. */
interface RemoteResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: unknown
}

/** A generated namespace as the browser module exposes it. */
interface RemoteNamespace {
  readonly [method: string]: ((...values: readonly unknown[]) => Promise<RemoteResult<unknown>>) | undefined
}

/**
 * Unwrap one generated Remote result. A successful void write carries
 * `value: undefined`, so success is decided by `ok`, never by value presence.
 * @param result - generated Remote outcome.
 * @returns the value of a successful call.
 */
function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok === true) return result.value as T
  if (result.error instanceof Error) throw result.error
  const failure = result.error as { readonly code?: unknown; readonly message?: unknown } | undefined
  throw Object.assign(
    new Error(typeof failure?.message === "string" ? failure.message : "matter: remote call failed"),
    {
      code: typeof failure?.code === "string" ? failure.code : undefined,
      cause: result.error,
    },
  )
}

/**
 * Build the transport over the installed generated namespaces.
 *
 * Every generated method is either no-argument or takes one value (an id or a
 * request object). The transport therefore accepts the same named argument
 * object as before and forwards its single value positionally.
 * @param ctx - client context carrying the gateway and namespace lookup.
 * @param gateway - shell Remote gateway to mount contributions on.
 * @returns the transport the cache reads through.
 */
function transportOf(ctx: DataClientContext, gateway: RemoteGateway): MatterTransport {
  let mounting: Promise<unknown>
  try {
    mounting = Promise.all([
      gateway.$mount(TYPERT_ISSUE),
      gateway.$mount(TYPERT_PROJECT),
      gateway.$mount(TYPERT_DOCUMENT),
    ])
  } catch (error) {
    mounting = Promise.reject(error)
  }
  // Observe early mount failure here; the first call still observes the same rejection.
  void mounting.catch(() => undefined)

  return {
    async call(method, args) {
      await mounting
      const separator = method.indexOf("/")
      if (separator <= 0 || separator === method.length - 1) {
        throw new Error(`matter client data: invalid Remote method "${method}"`)
      }
      const namespaceName = method.slice(0, separator)
      const action = method.slice(separator + 1)
      const namespace = ctx.get?.(`remote.${namespaceName}`) as RemoteNamespace | undefined
      const invoke = namespace?.[action]
      if (typeof invoke !== "function") {
        throw new Error(`matter client data: Remote method "${method}" is unavailable`)
      }
      const values = args === undefined ? [] : Object.values(args)
      if (values.length > 1) {
        throw new Error(`matter client data: Remote method "${method}" takes one value`)
      }
      return unwrap(await invoke.apply(namespace, values))
    },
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
    : transportOf(ctx, gateway))
  ctx.provide?.(MATTER_DATA_SERVICE, client)
  return client
}
