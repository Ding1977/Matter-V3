/**
 * Cordis host entry for the read-only references Remote surface.
 *
 * @module @matter/references-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import type { ActorContext, MatterDb } from "@matter/storage"
import { identityOf } from "./caller.ts"
import { ReferencesRemoteService } from "./remote.ts"
import { ReferencesService } from "./service.ts"

/** Loader label. */
export const name = "matter-references-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every call acts in; defaults to `default`. */
  readonly workspaceId?: string
}

/**
 * Publish the references Remote service.
 * @param ctx - owning context.
 * @param config - workspace override.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: config.workspaceId ?? "default" }
  void new ReferencesRemoteService(
    ctx,
    new ReferencesService(db),
    (invocation) => identityOf(invocation, owner),
  )
}
