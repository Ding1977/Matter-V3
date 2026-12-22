/**
 * Cordis host plugin: admit Matter personal-access tokens and browser sessions as
 * Peers, and serve Matter's browser sign-in routes.
 *
 * Registers one `AuthenticationProvider` on `connection.authentication`. A request
 * carrying `Authorization: Bearer <pat>` is verified with `verifyPersonalToken`;
 * without a bearer header the provider reads the `matter_session` cookie and
 * verifies it with `verifySession`. Either way the account is resolved to a
 * workspace role with `resolvePrincipal`, and a match mints a Peer whose principal
 * is `matter-member`. Anything else returns `undefined` so the next provider
 * (DSH's own token login) still gets its turn.
 *
 * When the webserver is present the plugin also registers the `/matter/auth/*`
 * routes (setup, login, logout, me, invites) from `routes.ts` for the browser to
 * obtain and clear that cookie.
 *
 * @module @matter/auth-host
 */

import type { Context } from "@deepseek-ai/cordis"
import { Peer, type ConnectionAuthentication, type ConnectionTrustRequest } from "@deepseek-ai/dsh-client-connection"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { createMatterPolicy, type MatterPolicy } from "./policy.ts"
import { SESSION_COOKIE, cookieOfHeaders, registerAuthRoutes, type WebServerLike } from "./routes.ts"
import { OidcClient, type OidcConfig } from "./oidc.ts"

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
  /** Force the `Secure` cookie attribute; defaults to the webserver protocol. */
  readonly secureCookie?: boolean
  /** Optional OIDC browser SSO provider; secrets must be injected in memory, never committed to config files. */
  readonly oidc?: OidcConfig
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
  const oidc = config.oidc === undefined ? undefined : new OidcClient(config.oidc, { ...(config.now === undefined ? {} : { now: config.now }) })

  // Registering the policy is what turns the role matrix into admission decisions:
  // every non-owner call resolves to `global` and is decided against these bindings.
  ctx.effect(
    () => remoteAccess.registerPolicy("matter-member", createMatterPolicy()),
    "matter-auth-host: matter-member policy",
  )

  /** One authenticated caller's account and token facts. */
  type Credentials = {
    readonly userId: string
    readonly tokenId?: string
    readonly scopes?: readonly string[]
  }

  /** Resolve a caller account through a PAT or a browser session cookie. */
  const credentialsOf = (headers: ConnectionTrustRequest["headers"]): Credentials | undefined => {
    const bearer = bearerOf(headers)
    if (bearer !== undefined) {
      const verified = identity.verifyPersonalToken({ token: bearer })
      if (verified === undefined) return undefined
      return {
        userId: verified.userId,
        tokenId: verified.tokenId,
        ...(verified.scopes.length === 0 ? {} : { scopes: verified.scopes }),
      }
    }
    const cookie = cookieOfHeaders(headers, SESSION_COOKIE)
    if (cookie === undefined) return undefined
    const session = identity.verifySession({ token: cookie })
    return session === undefined ? undefined : { userId: session.userId }
  }

  const removeProvider = auth.register({
    authenticate(request) {
      const credentials = credentialsOf(request.headers)
      if (credentials === undefined) return undefined
      const principal = identity.resolvePrincipal({ workspaceId, userId: credentials.userId })
      if (principal === undefined) return undefined
      const peer = new Peer(ctx, {
        principal: {
          kind: "matter-member",
          memberId: credentials.userId,
          workspaceId,
          role: principal.role,
          ...(credentials.tokenId === undefined ? {} : { tokenId: credentials.tokenId }),
          ...(credentials.scopes === undefined ? {} : { scopes: credentials.scopes }),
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

  // The routes need the webserver, but a host without one (CLI, Electron) still
  // keeps the PAT provider above.
  ctx.inject(["webServer"], (webCtx) => {
    const webServer = (webCtx as { webServer?: WebServerLike }).webServer
      ?? (webCtx.get("webServer") as WebServerLike | undefined)
    if (webServer === undefined) return
    const secureCookie = config.secureCookie ?? webServer.protocol === "https:"
    webCtx.effect(() => {
      const disposers = registerAuthRoutes({
        db,
        identity,
        workspaceId,
        secureCookie,
        ...(config.now === undefined ? {} : { now: config.now }),
        ...(oidc === undefined ? {} : { oidc }),
      }, webServer)
      return () => { for (const dispose of disposers) dispose() }
    }, "matter-auth-host: auth routes")
  })
}

export {
  createAuthRoutes,
  cookieOf,
  SESSION_COOKIE,
  CSRF_COOKIE,
  CSRF_HEADER,
  type AuthRouteDeps,
  type AuthRoute,
} from "./routes.ts"
export {
  OidcClient,
  OidcError,
  OidcTransactionCodec,
  OIDC_TRANSACTION_COOKIE,
  OIDC_TRANSACTION_TTL_SECONDS,
  type OidcConfig,
  type OidcDiscovery,
  type OidcTransaction,
  type VerifiedOidcIdentity,
} from "./oidc.ts"
