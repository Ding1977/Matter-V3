/**
 * Cordis host entry for the team Remote surface.
 *
 * @module @matter/team-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { TeamRemoteService } from "./remote.ts"
import { TeamRemoteBackend } from "./remote-backend.ts"
import { TeamControllerService, type TeamBackend } from "./service.ts"

/** Loader label. */
export const name = "matter-team-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  readonly url: string
  readonly tokenEnv?: string
}

/** Deployment choices for the controller. */
export interface Config {
  readonly workspaceId?: string
  readonly remote?: RemoteBackendConfig
  readonly now?: () => number
}

/**
 * Publish the team Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: TeamBackend): void => {
    void new TeamRemoteService(ctx, backend, (invocation) => identityOf(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new TeamRemoteBackend(client))
    return
  }
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mount(new TeamControllerService(db, config.now))
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    mount(new TeamControllerService(dbCtx.get("matterDb") as MatterDb, config.now))
  })
}
