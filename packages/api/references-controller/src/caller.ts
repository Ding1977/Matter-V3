/**
 * Who is calling the references surface.
 *
 * Visibility is decided from the invocation's principal on every call, never
 * from the actor context alone: `ActorContext` carries no role by design.
 *
 * @module @matter/references-controller/caller
 */

import type { Context } from "@deepseek-ai/cordis"
import type { MatterMemberPrincipal } from "@matter/identity"
import type { ActorContext } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"

/** Caller identity for one read. */
export interface CallerIdentity {
  /** Domain actor. */
  readonly actor: ActorContext
  /** Workspace role, the upper bound authorization input. */
  readonly role: MemberRole
  /** Token scopes; undefined means the full role (session or full-role PAT). */
  readonly scopes?: readonly string[]
}

/**
 * Read the caller of one invocation.
 *
 * No invocation (in-process call, tests) and an `owner` principal both answer the
 * deployment owner at `owner` role. A `matter-member` principal answers a member
 * actor with its own role. Any other principal kind answers `undefined`, which
 * the service treats as unavailable.
 * @param invocation - `ctx.invocation`, `undefined` outside a Remote call.
 * @param fallback - owner actor used when no non-owner principal is present.
 * @returns the identity, or `undefined` for an unknown principal kind.
 */
export function identityOf(
  invocation: Context["invocation"],
  fallback: ActorContext,
): CallerIdentity | undefined {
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
