/**
 * Unified request authorization: workspace role, token scope and resource
 * member role in one decision.
 *
 * 1. The role × action matrix is the upper bound.
 * 2. A non-empty token scope list narrows the allowed actions.
 * 3. When the check is for an existing resource instance, the caller's resource
 *    member role narrows it again; a caller that is not a member of that resource
 *    is refused. The resource member role is an authorization input only; member
 *    kind never appears here.
 *
 * Collection listings pass no resource instance and filter their rows with the
 * same resource-member rule; create actions have no instance yet and are decided
 * by role and scope alone.
 *
 * @module @matter/authorize/decision
 */

import type { AuthorizationAction, ChannelParticipantRole, MemberRole, TeamRole } from "@matter/vocab"
import { decide, type Decision, type Ownership } from "./matrix.ts"
import { scopeAllows } from "./scope.ts"

/**
 * Membership of the caller in one channel instance.
 *
 * `role: null` means the caller is not a participant of that channel and must be
 * denied every channel action on it.
 */
export interface ChannelResourceScope {
  readonly kind: "channel"
  readonly role: ChannelParticipantRole | null
}

/**
 * Membership of the caller in one team instance.
 *
 * `role: null` means the caller is not a team member; for `team.manageOwn` a
 * non-lead needs workspace owner/admin to bypass, which `decideRequest` checks.
 */
export interface TeamResourceScope {
  readonly kind: "team"
  readonly role: TeamRole | null
}

/** Resource-instance membership passed to {@link decideRequest}. */
export type ResourceScope = ChannelResourceScope | TeamResourceScope

/**
 * Channel actions each participant role may perform on one channel.
 *
 * Workspace role and token scope still apply first; this table can only narrow.
 */
const CHANNEL_ROLE_ACTIONS: Readonly<Record<ChannelParticipantRole, ReadonlySet<AuthorizationAction>>> = {
  owner: new Set(["channel.read", "channel.post", "channel.manage"]),
  worker: new Set(["channel.read", "channel.post"]),
  observer: new Set(["channel.read"]),
}

/**
 * Whether one resource member role permits an action on that resource.
 *
 * Actions outside the resource's action family are not narrowed by resource
 * membership; the workspace matrix and token scope still govern them.
 * @param resource - resource instance and the caller's member role on it.
 * @param action - authorization action being attempted.
 * @param workspaceRole - workspace role, used for the team owner/admin bypass.
 * @returns whether the resource member role allows the action.
 */
export function resourceAllows(
  resource: ResourceScope,
  action: AuthorizationAction,
  workspaceRole?: MemberRole,
): boolean {
  if (action.startsWith("channel.")) {
    if (resource.kind !== "channel" || resource.role === null) return false
    return CHANNEL_ROLE_ACTIONS[resource.role].has(action)
  }
  if (action.startsWith("team.")) {
    if (resource.kind !== "team") return false
    if (action === "team.manageOwn") {
      if (resource.role === "lead") return true
      return workspaceRole === "owner" || workspaceRole === "admin"
    }
    return true
  }
  return true
}

/** Input for one unified authorization decision. */
export interface RequestDecisionInput {
  /** Workspace role, the upper bound. */
  readonly role: MemberRole
  /** Personal token scopes; undefined or empty means the full role. */
  readonly scopes?: readonly string[]
  /** Authorization action being attempted. */
  readonly action: AuthorizationAction
  /** Ownership fact for `own` cells. */
  readonly ownership?: Ownership
  /** Per-resource grant fact for `granted` cells. */
  readonly granted?: boolean
  /** Resource-instance membership when the action targets one existing resource. */
  readonly resource?: ResourceScope
}

/**
 * Decide one request across role, token scope and resource membership.
 * @param input - workspace role, scopes, action, facts and optional resource.
 * @returns the decision and the layer that refused it when denied.
 */
export function decideRequest(input: RequestDecisionInput): Decision {
  const base = decide({
    role: input.role,
    action: input.action,
    ...(input.ownership === undefined ? {} : { ownership: input.ownership }),
    ...(input.granted === undefined ? {} : { granted: input.granted }),
  })
  if (!base.allowed) return base
  if (!scopeAllows(input.scopes, input.action)) return { allowed: false, reason: "scope" }
  if (input.resource !== undefined && !resourceAllows(input.resource, input.action, input.role)) {
    return { allowed: false, reason: "resource-role" }
  }
  return base
}
