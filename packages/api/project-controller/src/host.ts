/**
 * Cordis host entry for the project Remote surface.
 *
 * Injects the shared database, constructs the orchestration and the Remote
 * service, and pins the acting principal to the deployment owner until the
 * identity stage lands.
 *
 * @module @matter/project-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { actorOfInvocation } from "@matter/identity"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectRemoteService } from "./remote.ts"
import { ProjectService } from "./service.ts"

/** Loader label. */
export const name = "matter-project-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every call acts in; defaults to `default`. */
  readonly workspaceId?: string
}

/**
 * Publish the project Remote service.
 * @param ctx - owning context.
 * @param config - workspace override.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: config.workspaceId ?? "default" }
  void new ProjectRemoteService(ctx, new ProjectService(db), (invocation) => actorOfInvocation(invocation, owner))
}
