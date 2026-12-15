/**
 * Cordis host entry for the realtime Remote surface.
 *
 * @module @matter/realtime-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createIdentityService } from "@matter/identity"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { RealtimeRemoteService } from "./remote.ts"
import { RealtimeService } from "./service.ts"
import { registerSseRoute, type SseWebServer } from "./sse.ts"

/** Loader label. */
export const name = "matter-realtime-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every call acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
}

/**
 * Publish the realtime Remote service.
 * @param ctx - owning context.
 * @param config - workspace override.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const workspaceId = config.workspaceId ?? "default"
  const now = config.now ?? Date.now
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const service = new RealtimeService(db)
  void new RealtimeRemoteService(
    ctx,
    service,
    (invocation) => identityOf(invocation, owner) ?? { actor: owner, role: "viewer" },
  )

  // The SSE route needs the webserver; a host without one still keeps the Remote stream.
  ctx.inject(["webServer"], (webCtx) => {
    const webServer = (webCtx as { webServer?: SseWebServer }).webServer
      ?? (webCtx.get("webServer") as SseWebServer | undefined)
    if (webServer === undefined) return
    const identity = createIdentityService(db, { now })
    webCtx.effect(
      () => registerSseRoute({ db, identity, workspaceId, service, now }, webServer),
      "matter-realtime-controller: SSE route",
    )
  })
}
