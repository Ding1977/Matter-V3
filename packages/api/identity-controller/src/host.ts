/**
 * Cordis host entry for the identity Remote surface.
 *
 * Local mode injects `matterDb` and mounts the in-process service. Remote mode
 * (`remote: { url, tokenEnv? }`) opens no database and forwards the same Remote
 * methods to the standalone Matter data service.
 *
 * @module @matter/identity-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { IdentityRemoteService } from "./remote.ts"
import { IdentityRemoteBackend } from "./remote-backend.ts"
import { IdentityControllerService, type IdentityBackend } from "./service.ts"

/** Loader label. */
export const name = "matter-identity-controller"

/** Services required before this plugin may mount; local `matterDb` is resolved lazily. */
export const inject = [] as const

/** Remote backend selection. */
export interface RemoteBackendConfig {
  /** Base URL of the standalone Matter data service. */
  readonly url: string
  /** Environment variable holding the personal token; defaults to `MATTER_TOKEN`. */
  readonly tokenEnv?: string
}

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every local call acts in; defaults to `default`. */
  readonly workspaceId?: string
  /** When set, forward to the standalone service instead of opening a local database. */
  readonly remote?: RemoteBackendConfig
}

/**
 * Publish the identity Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: IdentityBackend): void => {
    void new IdentityRemoteService(ctx, backend, (invocation) => identityOf(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new IdentityRemoteBackend(client))
    return
  }
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mount(new IdentityControllerService(db))
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    mount(new IdentityControllerService(dbCtx.get("matterDb") as MatterDb))
  })
}
