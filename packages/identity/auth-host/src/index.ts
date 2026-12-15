/**
 * Cordis host plugin: admit Matter personal-access tokens as Peers.
 *
 * Registers one `AuthenticationProvider` on `connection.authentication`. A request
 * carrying `Authorization: Bearer <pat>` is verified with `verifyPersonalToken`
 * and resolved to a workspace role with `resolvePrincipal`; on success the provider
 * mints a Peer whose principal is `matter-member`. Anything else returns `undefined`
 * so the next provider (DSH's own token login) still gets its turn.
 *
 * The provider never reads cookies: browser sessions need an HTTP response to set
 * one, which is a later slice. CLI and agent callers are the audience here.
 *
 * @module @matter/auth-host
 */

import type { Context } from "@deepseek-ai/cordis"
import { Peer, type ConnectionAuthentication, type ConnectionTrustRequest } from "@deepseek-ai/dsh-client-connection"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { createMatterPolicy, type MatterPolicy } from "./policy.ts"

/** Loader label. */
export const name = "matter-auth-host"

/** Services required before this plugin may mount. */
export const inject = ["connection.authentication", "matterDb", "remoteAccess"] as const

/** Deployment choices for the provider. */
export interface Config {
  /** Workspace a bearer token acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
}

/**
 * Read one header from either carrier shape (Fetch `Headers` or node:http record).
 * @param headers - request headers.
 * @param name - lower-case header name.
 * @returns the header value, or `undefined`.
 */
function headerOf(headers: ConnectionTrustRequest["headers"], name: string): string | undefined {
  const fetchHeaders = headers as { get?: (key: string) => string | null }
  if (typeof fetchHeaders.get === "function") {
    const value = fetchHeaders.get(name)
    return value === null ? undefined : value
  }
  const record = headers as Readonly<Record<string, string | readonly string[] | undefined>>
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name)
  if (key === undefined) return undefined
  const value = record[key]
  if (value === undefined) return undefined
  return typeof value === "string" ? value : value[0]
}

/**
 * Extract a Bearer token from the authorization header.
 * @param headers - request headers.
 * @returns the token, or `undefined` when the header is absent or not Bearer.
 */
function bearerOf(headers: ConnectionTrustRequest["headers"]): string | undefined {
  const value = headerOf(headers, "authorization")
  if (value === undefined) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(value.trim())
  return match?.[1]?.trim()
}

/**
 * Register the Bearer provider.
 * @param ctx - owning context with `connection.authentication` and `matterDb`.
 * @param config - workspace and clock overrides.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const workspaceId = config.workspaceId ?? "default"
  const identity: IdentityService = createIdentityService(db, {
    ...(config.now === undefined ? {} : { now: config.now }),
  })
  const auth = ctx.get("connection.authentication") as ConnectionAuthentication
  // dispatches by principal kind string; typed narrowly to avoid the
  // rc.1/rc.2 typert-protocol split described in policy.ts
  const remoteAccess = ctx.get("remoteAccess") as {
    registerPolicy(kind: string, policy: MatterPolicy): () => void
  }
  const peers: Peer[] = []

  // Registering the policy is what turns the role matrix into admission decisions:
  // every non-owner call resolves to `global` and is decided against these bindings.
  ctx.effect(
    () => remoteAccess.registerPolicy("matter-member", createMatterPolicy()),
    "matter-auth-host: matter-member policy",
  )

  const removeProvider = auth.register({
    authenticate(request) {
      const token = bearerOf(request.headers)
      if (token === undefined) return undefined
      const verified = identity.verifyPersonalToken({ token })
      if (verified === undefined) return undefined
      const principal = identity.resolvePrincipal({ workspaceId, userId: verified.userId })
      if (principal === undefined) return undefined
      const peer = new Peer(ctx, {
        principal: {
          kind: "matter-member",
          memberId: verified.userId,
          workspaceId,
          role: principal.role,
        },
      })
      peers.push(peer)
      return peer
    },
  })

  ctx.effect(() => () => {
    void removeProvider()
    const created = peers.splice(0)
    for (const peer of created) void peer.dispose()
  }, "matter-auth-host: dispose peers")
}
