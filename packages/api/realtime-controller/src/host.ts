/**
 * Cordis host entry for the realtime Remote surface.
 *
 * Local mode (default) serves `matterEvents/follow` from the outbox cursor and
 * registers the SSE route over the local database. Remote mode
 * (`remote: { url, tokenEnv? }`) opens no database: `follow` consumes the
 * standalone service's SSE stream, and the host's SSE route transparently
 * proxies the caller's bearer/cookie headers to that service.
 *
 * @module @matter/realtime-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createIdentityService } from "@matter/identity"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { RealtimeRemoteService, type RealtimeEventFilter } from "./remote.ts"
import { RealtimeRemoteBackend } from "./remote-backend.ts"
import { createRemoteSseProxy } from "./remote-sse-proxy.ts"
import { RealtimeService, type RealtimeBackend } from "./service.ts"
import { registerSseRoute, SSE_PATH, type SseWebServer } from "./sse.ts"
import { eventVisible } from "./visibility.ts"

/** Loader label. */
export const name = "matter-realtime-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  /** Base URL of the standalone Matter data service, for example `http://192.168.3.153:3211`. */
  readonly url: string
  /** Environment variable holding the personal token; defaults to `MATTER_TOKEN`. */
  readonly tokenEnv?: string
}

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every local call acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** When set, forward to the standalone service instead of opening a local database. */
  readonly remote?: RemoteBackendConfig
}

/**
 * Register the SSE route on the DSH webserver when one exists.
 * @param ctx - owning context.
 * @param webCtxCallback - callback registering the route.
 */
function withWebServer(ctx: Context, webCtxCallback: (webServer: SseWebServer) => void): void {
  ctx.inject(["webServer"], (webCtx) => {
    const webServer = (webCtx as { webServer?: SseWebServer }).webServer
      ?? (webCtx.get("webServer") as SseWebServer | undefined)
    if (webServer === undefined) return
    webCtxCallback(webServer)
  })
}

/**
 * Publish the realtime Remote service.
 * @param ctx - owning context.
 * @param config - workspace, clock, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const now = config.now ?? Date.now
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: RealtimeBackend, filter?: RealtimeEventFilter): void => {
    void new RealtimeRemoteService(
      ctx,
      backend,
      (invocation) => identityOf(invocation, owner) ?? { actor: owner, role: "viewer" },
      filter,
    )
  }

  if (config.remote !== undefined) {
    const remote = config.remote
    const tokenEnv = remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: remote.url, token: () => process.env[tokenEnv] })
    mount(new RealtimeRemoteBackend(client))
    withWebServer(ctx, (webServer) => {
      const handler = createRemoteSseProxy(client.baseUrl)
      ctx.effect(
        () => webServer.register({ kind: "exact", path: SSE_PATH, auth: "anonymous", handler: (req, res) => { void handler(req, res) } }),
        "matter-realtime-controller: remote SSE proxy",
      )
    })
    return
  }

  const mountLocal = (db: MatterDb): void => {
    const service = new RealtimeService(db)
    mount(service, (caller, event) => eventVisible(db, workspaceId, {
      userId: caller.actor.actorId,
      role: caller.role,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
    }, event))
    withWebServer(ctx, (webServer) => {
      const identity = createIdentityService(db, { now })
      ctx.effect(
        () => registerSseRoute({ db, identity, workspaceId, service, now }, webServer),
        "matter-realtime-controller: SSE route",
      )
    })
  }
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mountLocal(db)
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    mountLocal(dbCtx.get("matterDb") as MatterDb)
  })
}
