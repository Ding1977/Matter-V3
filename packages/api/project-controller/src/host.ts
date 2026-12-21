/**
 * Cordis host entry for the project Remote surface.
 *
 * Local mode (default) injects `matterDb` and mounts the in-process service.
 * Remote mode (`remote: { url, tokenEnv? }`) opens no database and forwards the
 * same Remote methods to the standalone Matter data service over HTTP.
 *
 * @module @matter/project-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { actorOfInvocation } from "@matter/identity"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectRemoteService } from "./remote.ts"
import { ProjectRemoteBackend } from "./remote-backend.ts"
import { ProjectService, type ProjectBackend } from "./service.ts"

/** Loader label. */
export const name = "matter-project-controller"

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
  /** When set, forward to the standalone service instead of opening a local database. */
  readonly remote?: RemoteBackendConfig
}

/**
 * Publish the project Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: ProjectBackend): void => {
    void new ProjectRemoteService(ctx, backend, (invocation) => actorOfInvocation(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new ProjectRemoteBackend(client))
    return
  }
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mount(new ProjectService(db))
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    const late = dbCtx.get("matterDb") as MatterDb
    mount(new ProjectService(late))
  })
}
