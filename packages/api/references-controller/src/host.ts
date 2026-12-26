/**
 * Cordis host entry for the read-only references Remote surface.
 *
 * Local mode (default) injects `matterDb`. Remote mode (`remote: { url, tokenEnv? }`)
 * opens no database and forwards the two reads to the standalone service.
 *
 * @module @matter/references-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { createRepoReader } from "./reader.ts"
import { ReferencesRemoteService } from "./remote.ts"
import { ReferencesRemoteBackend } from "./remote-backend.ts"
import { ReferencesService, type ReferencesBackend } from "./service.ts"

/** Loader label. */
export const name = "matter-references-controller"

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
  /** Repository checkouts by `repoId` for reading `source = repo` document bodies. */
  readonly repoRoots?: Readonly<Record<string, string>>
}

/**
 * Publish the references Remote service.
 * @param ctx - owning context.
 * @param config - workspace, remote backend or both.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const workspaceId = config.workspaceId ?? "default"
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId }
  const mount = (backend: ReferencesBackend): void => {
    void new ReferencesRemoteService(ctx, backend, (invocation) => identityOf(invocation, owner))
  }
  if (config.remote !== undefined) {
    const tokenEnv = config.remote.tokenEnv ?? "MATTER_TOKEN"
    const client = createMatterHttpClient({ baseUrl: config.remote.url, token: () => process.env[tokenEnv] })
    mount(new ReferencesRemoteBackend(client))
    return
  }
  const reader = config.repoRoots === undefined ? undefined : createRepoReader(config.repoRoots)
  const db = ctx.get("matterDb") as MatterDb | undefined
  if (db !== undefined) {
    mount(new ReferencesService(db, reader))
    return
  }
  ctx.inject(["matterDb"], (dbCtx) => {
    mount(new ReferencesService(dbCtx.get("matterDb") as MatterDb, reader))
  })
}
