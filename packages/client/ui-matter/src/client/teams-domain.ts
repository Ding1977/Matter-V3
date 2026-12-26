/**
 * Pure team helpers shared by the list, create dialog and detail view:
 * caller/team permissions, roster validation, member labels and failure copy.
 *
 * Permissions mirror `decideRequest`: workspace role is the upper bound, a
 * non-empty token scope narrows it, and a team lead only narrows `manageOwn`.
 *
 * @module @matter/ui-matter/client/teams-domain
 */

import type { MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { TeamDto, TeamMemberDto, TeamMemberInputDto } from "@matter/team-controller/types"
import type { Translate } from "./locale.ts"

/** Effective operations the current caller may attempt on a team. */
export interface TeamAccess {
  /** Workspace owner/admin with team.create scope. */
  readonly canCreate: boolean
  /** Workspace owner/admin with team.archive scope. */
  readonly canArchive: boolean
  /** Caller is on this team's roster as lead. */
  readonly isLead: boolean
  /** Team lead (not viewer) or workspace owner/admin with team.manageOwn scope. */
  readonly canManage: boolean
}

/**
 * Whether a token scope list allows one team action.
 * @param me - caller identity, when known.
 * @param action - authorization action.
 * @returns whether the action is inside the token scopes.
 */
function scopeAllows(me: WhoAmIDto, action: string): boolean {
  return me.scopes === undefined || me.scopes.length === 0 || me.scopes.includes(action)
}

/**
 * Compute effective team operations for one caller and optional team.
 * @param me - current caller identity; undefined keeps every operation disabled.
 * @param team - team whose roster supplies the lead role.
 * @returns the operation flags.
 */
export function teamAccess(me: WhoAmIDto | undefined, team?: Pick<TeamDto, "members">): TeamAccess {
  if (me === undefined) {
    return { canCreate: false, canArchive: false, isLead: false, canManage: false }
  }
  const admin = me.role === "owner" || me.role === "admin"
  const isLead = team !== undefined && team.members.some(member => member.memberId === me.userId && member.role === "lead")
  return {
    canCreate: admin && scopeAllows(me, "team.create"),
    canArchive: admin && scopeAllows(me, "team.archive"),
    isLead,
    canManage: scopeAllows(me, "team.manageOwn")
      && (admin || (me.role !== "viewer" && isLead)),
  }
}

/**
 * Whether a team's metadata and roster are editable right now.
 * @param team - current team.
 * @param me - current caller identity.
 * @returns true when the caller may manage a live team.
 */
export function teamEditable(team: TeamDto, me: WhoAmIDto | undefined): boolean {
  return team.archivedAt === undefined && teamAccess(me, team).canManage
}

/** Return the roster members marked as lead. */
export function teamLeads(team: Pick<TeamDto, "members">): readonly TeamMemberDto[] {
  return team.members.filter(member => member.role === "lead")
}

/** Return the roster entry count. */
export function teamMemberCount(team: Pick<TeamDto, "members">): number {
  return team.members.length
}

/**
 * Resolve one member id to a readable directory label with safe fallbacks.
 * @param members - workspace member directory.
 * @param id - member id.
 * @returns name, email, or the raw id.
 */
export function memberLabel(members: readonly MemberDto[], id: string): string {
  const member = members.find(entry => entry.userId === id)
  if (member === undefined) return id
  if (member.name !== "") return member.name
  if (member.email !== "") return member.email
  return id
}

/**
 * Label for a member picker option; Agent accounts carry a visible suffix.
 * @param member - member directory row.
 * @param t - dictionary lookup.
 * @returns the option label.
 */
export function memberOptionLabel(member: MemberDto, t: Translate): string {
  const base = member.name !== "" ? member.name : member.email !== "" ? member.email : member.userId
  return member.kind === "agent" ? `${base} · ${t("membersKindAgent")}` : base
}

/**
 * Validate a roster draft before create/save.
 * @param members - draft roster.
 * @param requireLead - whether the roster itself must contain a lead.
 * @returns the localized error key, or null when valid.
 */
export function validateRoster(
  members: readonly TeamMemberInputDto[],
  requireLead = true,
): string | null {
  const seen = new Set<string>()
  let hasLead = false
  for (const member of members) {
    const id = member.memberId.trim()
    if (id === "") return "teamRosterInvalid"
    if (member.role !== "lead" && member.role !== "member") return "teamRosterInvalid"
    if (seen.has(id)) return "teamRosterDuplicate"
    seen.add(id)
    if (member.role === "lead") hasLead = true
  }
  if (requireLead && !hasLead) return "teamRosterNeedLead"
  return null
}

/**
 * Snapshot a team roster into an editable draft.
 * @param team - team DTO.
 * @returns fresh member inputs.
 */
export function rosterDraftOf(team: Pick<TeamDto, "members">): readonly TeamMemberInputDto[] {
  return team.members.map(member => ({
    memberId: member.memberId,
    role: member.role === "lead" ? "lead" : "member",
  }))
}

/**
 * Map a backend/transport failure to short user-facing copy.
 * @param cause - thrown error.
 * @param t - dictionary lookup.
 * @returns localized failure message.
 */
export function teamErrorMessage(cause: unknown, t: Translate): string {
  const code = typeof cause === "object" && cause !== null
    ? (cause as { readonly code?: unknown }).code
    : undefined
  if (code === "team/forbidden") return t("teamErrorForbidden")
  if (code === "team/not-found") return t("teamErrorNotFound")
  if (code === "team/conflict") return t("teamErrorConflict")
  if (code === "team/invalid-request") return t("teamErrorInvalid")
  return cause instanceof Error ? cause.message : String(cause)
}
