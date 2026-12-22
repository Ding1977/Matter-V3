/**
 * Row-level event visibility shared by the standalone SSE route and the DSH
 * Remote stream.
 *
 * Team-scoped entities are narrowed by `teamScopeVisible`; private documents
 * additionally require the role matrix plus an explicit `document.viewPrivate`
 * grant. The caller's role and token scope are re-read by each transport on
 * every event, so revocation and role changes land on the next frame.
 *
 * @module @matter/realtime-controller/visibility
 */

import { decideRequest } from "@matter/authorize"
import { hasResourceGrant } from "@matter/identity"
import { entityTeamVisible } from "@matter/team"
import type { MatterEvent } from "@matter/events"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"

/** Caller facts needed to filter one event. */
export interface EventCaller {
  /** Account id for team predicates and per-resource grants. */
  readonly userId: string
  /** Workspace role. */
  readonly role: MemberRole
  /** Non-empty token scopes; absent means the full role. */
  readonly scopes?: readonly string[]
}

/**
 * Decide whether one event may be delivered to one caller.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param caller - resolved caller facts.
 * @param event - outbox event.
 * @returns whether the caller may receive the frame.
 */
export function eventVisible(
  db: MatterDb,
  workspaceId: string,
  caller: EventCaller,
  event: MatterEvent,
): boolean {
  if (!entityTeamVisible(db, { workspaceId, userId: caller.userId, role: caller.role }, event.entity.kind, event.entity.id)) {
    return false
  }
  if (event.entity.kind !== "document") return true
  const record = db.read(tx => tx.documents.get(event.entity.id))
  if (record === undefined || record.workspaceId !== workspaceId || record.deletedAt !== undefined) return false
  if (record.visibility !== "private") return true
  const granted = hasResourceGrant(db, {
    workspaceId,
    resourceKind: "document",
    resourceId: record.id,
    memberId: caller.userId,
    action: "document.viewPrivate",
  })
  return decideRequest({
    role: caller.role,
    action: "document.viewPrivate",
    ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
    ...(granted ? { granted: true } : {}),
  }).allowed
}
