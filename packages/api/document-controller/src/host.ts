/**
 * Cordis host entry for the document Remote surface.
 *
 * @module @matter/document-controller/host
 */

import type { Context } from "@deepseek-ai/cordis"
import { decide } from "@matter/authorize"
import { actorOfInvocation } from "@matter/identity"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { DocumentRemoteService } from "./remote.ts"
import { DocumentService } from "./service.ts"

/**
 * Read the workspace role a non-owner actor carries.
 *
 * `ActorContext` deliberately holds only ids, so the role is looked up through the
 * membership cache the identity service fills; until that lookup is wired here the
 * caller is treated as a plain `member`.
 * @param actor - acting principal.
 * @returns the role, or `undefined` for an actor that is not a member.
 */
function roleOf(actor: ActorContext): MemberRole | undefined {
  if (actor.kind === "member") return "member"
  if (actor.kind === "service") return "admin"
  return undefined
}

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

  /**
   * Who may read one document.
   *
   * The deployment owner sees everything. A member is admitted by the role matrix:
   * `document.viewPrivate` for a private node, `resource.view` otherwise. The grant
   * flag is `false` for now — per-resource grants need a table the identity stage
   * has not built, and passing `true` would make the check meaningless.
   */
  const visibility = (actor: ActorContext, document: DocumentRecord): boolean => {
    if (actor.kind === "owner") return true
    const role = roleOf(actor)
    if (role === undefined) return false
    const action = document.visibility === "private" ? "document.viewPrivate" : "resource.view"
    return decide({ role, action }).allowed
  }

  void new DocumentRemoteService(
    ctx,
    new DocumentService(db, undefined, visibility),
    (invocation) => actorOfInvocation(invocation, owner),
  )
}
