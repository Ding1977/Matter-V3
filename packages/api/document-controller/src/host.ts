/**
 * Cordis host entry for the document Remote surface.
 *
 * @module @matter/document-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { actorOfInvocation } from "@matter/identity"
import type { ActorContext, MatterDb } from "@matter/storage"
import { DocumentRemoteService } from "./remote.ts"
import { DocumentService } from "./service.ts"

/** Loader label. */
export const name = "matter-document-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every call acts in; defaults to `default`. */
  readonly workspaceId?: string
}

/**
 * Publish the document Remote service.
 * @param ctx - owning context.
 * @param config - workspace override.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: config.workspaceId ?? "default" }
  void new DocumentRemoteService(ctx, new DocumentService(db), (invocation) => actorOfInvocation(invocation, owner))
}
