/**
 * Cordis host entry for the work-item Remote surface.
 *
 * @module @matter/issue-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { actorOfInvocation } from "@matter/identity"
import type { ActorContext, MatterDb } from "@matter/storage"
import { IssueRemoteService } from "./remote.ts"
import { IssueService } from "./service.ts"

/** Loader label. */
export const name = "matter-issue-controller"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment choices for the controller. */
export interface Config {
  /** Workspace every call acts in; defaults to `default`. */
  readonly workspaceId?: string
}

/**
 * Publish the work-item Remote service.
 * @param ctx - owning context.
 * @param config - workspace override.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const db = ctx.get("matterDb") as MatterDb
  const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: config.workspaceId ?? "default" }
  void new IssueRemoteService(ctx, new IssueService(db), (invocation) => actorOfInvocation(invocation, owner))
}
