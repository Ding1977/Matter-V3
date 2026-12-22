/**
 * Who is calling the identity administration surface.
 *
 * The workspace role and token scopes are the same authorization inputs the
 * gateway policy uses; a matter-member principal answers with its own role and
 * narrowing scopes, the owner fallback answers with the owner role.
 *
 * @module @matter/identity-controller/caller
 */

import type { Context } from "@deepseek-ai/cordis"
import type { MatterMemberPrincipal } from "@matter/identity"
import type { ActorContext } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import type { IdentityCaller } from "./service.ts"

/**
 * Read one caller identity from an invocation.
 * @param invocation - `ctx.invocation`, `undefined` outside a Remote call.
 * @param fallback - owner actor used when no non-owner principal is present.
 * @returns the identity, or `undefined` for an unknown principal kind.
 */
export function identityOf(
  invocation: Context["invocation"],
  fallback: ActorContext,
): IdentityCaller | undefined {
  const principal = invocation?.peer.principal
  if (principal === undefined || principal.kind === "owner") {
    return { actor: fallback, role: "owner" }
  }
  if (principal.kind === "matter-member") {
    const member = principal as MatterMemberPrincipal
    return {
      actor: { kind: "member", actorId: member.memberId, workspaceId: member.workspaceId },
      role: member.role,
      ...(member.scopes === undefined ? {} : { scopes: member.scopes }),
    }
  }
  return undefined
}
