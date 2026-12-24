/**
 * Who is calling the comment surface.
 *
 * @module @matter/comment-controller/caller
 */

import type { Context } from "@deepseek-ai/cordis"
import { actorOfInvocation } from "@matter/identity"
import type { ActorContext } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import type { CommentCaller } from "./service.ts"

/**
 * Read the workspace role a local actor carries.
 * @param actor - acting principal.
 * @returns the role.
 */
export function roleOfActor(actor: ActorContext): MemberRole {
  if (actor.kind === "owner") return "owner"
  if (actor.kind === "service") return "admin"
  return "member"
}

/**
 * Read one caller identity from an invocation.
 * @param invocation - `ctx.invocation`, `undefined` outside a Remote call.
 * @param fallback - owner actor used when no non-owner principal is present.
 * @returns the caller with its derived role.
 */
export function commentCallerOf(
  invocation: Context["invocation"],
  fallback: ActorContext,
): CommentCaller {
  const actor = actorOfInvocation(invocation, fallback)
  return { actor, role: roleOfActor(actor) }
}
