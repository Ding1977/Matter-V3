/**
 * Pure view-model helpers for the user-facing members page: category grouping,
 * search normalization, stable ordering, role copy keys, permission checks and
 * relative-time / email formatting. Components stay presentational and read
 * every rule from this module so the row menu and the detail page cannot drift.
 *
 * @module @matter/ui-matter/client/views/members/members-view-model
 */

import { TOKEN_SCOPES } from "@matter/vocab"
import type { MemberChannelDto, MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { Translate } from "../../locale.ts"

/** Filter value of the segmented category control. */
export type MembersFilter = "all" | "human" | "bot" | "agent"

/** Read-only Bot projection consumed only when a source exposes `listBots`. */
export interface MemberBotSummary {
  readonly id: string
  readonly name: string
  readonly purpose?: string
  readonly lastActiveAt?: number
  readonly avatar?: string
  readonly avatarColor?: string
}

/** Workspace-wide actions derived from the caller identity and token scopes. */
export interface WorkspacePermissions {
  /** Caller is workspace owner or admin. */
  readonly isAdmin: boolean
  /** Can edit organization name / description. */
  readonly canEditOrg: boolean
  /** Can invite members and revoke invitations. */
  readonly canInvite: boolean
  /** Can add Agent accounts (requires a manageable channel at call time). */
  readonly canAddAgent: boolean
  /** Can manage the caller's own personal tokens. */
  readonly canManageOwnTokens: boolean
}

const ROLE_RANK: Readonly<Record<string, number>> = {
  owner: 0,
  admin: 1,
  member: 2,
  viewer: 3,
}

const ROLE_HINT_KEYS: Readonly<Record<string, string>> = {
  owner: "membersRoleHint_owner",
  admin: "membersRoleHint_admin",
  member: "membersRoleHint_member",
  viewer: "membersRoleHint_viewer",
}

const ACCESS_ROLE_KEYS: Readonly<Record<string, string>> = {
  worker: "membersAccessRole_worker",
  observer: "membersAccessRole_observer",
  owner: "membersAccessRole_owner",
}

/**
 * Whether a narrowing token scope allows one action. Missing or empty scopes
 * inherit the full workspace role.
 * @param me - caller identity, when known.
 * @param action - authorization action name.
 * @returns whether the action is inside the token scopes.
 */
export function scopeAllows(me: WhoAmIDto | undefined, action: string): boolean {
  if (me === undefined) return false
  return me.scopes === undefined || me.scopes.length === 0 || me.scopes.includes(action)
}

/**
 * Compute workspace-wide permissions for one caller.
 * @param me - caller identity, when known.
 * @returns permission flags.
 */
export function workspacePermissions(me: WhoAmIDto | undefined): WorkspacePermissions {
  const isAdmin = me !== undefined && (me.role === "owner" || me.role === "admin")
  return {
    isAdmin,
    canEditOrg: isAdmin && scopeAllows(me, "workspace.settings"),
    canInvite: isAdmin && scopeAllows(me, "member.invite"),
    canAddAgent: isAdmin && scopeAllows(me, "member.invite"),
    canManageOwnTokens: scopeAllows(me, "token.manageOwn"),
  }
}

/**
 * Map a member to the two member categories shown in the directory.
 * `kind` only affects display; it never participates in authorization.
 * @param member - workspace member.
 * @returns human or agent.
 */
export function memberCategory(member: Pick<MemberDto, "kind">): "human" | "agent" {
  return member.kind === "agent" ? "agent" : "human"
}

/**
 * Relative position of a workspace role for ordering.
 * @param role - member role name.
 * @returns numeric rank; unknown roles sort last.
 */
export function roleRank(role: string): number {
  return ROLE_RANK[role] ?? Number.MAX_SAFE_INTEGER
}

/**
 * Whether a member is the caller themself.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the ids match.
 */
export function isSelf(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId">): boolean {
  return me !== undefined && me.userId === member.userId
}

/**
 * Whether a non-owner caller must treat an owner row as protected.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the owner row is protected from this caller.
 */
export function isProtectedOwner(me: WhoAmIDto | undefined, member: Pick<MemberDto, "role">): boolean {
  return member.role === "owner" && me?.role !== "owner"
}

/**
 * Whether the caller may change one member's workspace role.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the change-role action should be offered.
 */
export function canChangeMemberRole(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId" | "role">): boolean {
  if (me === undefined) return false
  if (!workspacePermissions(me).isAdmin) return false
  if (!scopeAllows(me, "member.setRole")) return false
  return !isSelf(me, member) && !isProtectedOwner(me, member)
}

/**
 * Whether the caller may remove one member.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the remove action should be offered.
 */
export function canRemoveMember(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId" | "role">): boolean {
  if (me === undefined) return false
  if (!workspacePermissions(me).isAdmin) return false
  if (!scopeAllows(me, "member.remove")) return false
  return !isSelf(me, member) && !isProtectedOwner(me, member)
}

/**
 * Whether the caller may enable or disable one member's account.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the status action should be offered.
 */
export function canChangeMemberStatus(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId" | "role">): boolean {
  if (me === undefined) return false
  if (!workspacePermissions(me).isAdmin) return false
  if (!scopeAllows(me, "member.setStatus")) return false
  return !isSelf(me, member) && !isProtectedOwner(me, member)
}

/**
 * Dictionary key explaining why the account status action is unavailable, or
 * `undefined` when the caller may perform it.
 * @param me - caller identity.
 * @param member - target member.
 * @param hasPort - whether `setAccountStatus` exists on the source.
 * @returns locale key of the blocking reason, when blocked.
 */
export function statusBlockedHintKey(
  me: WhoAmIDto | undefined,
  member: Pick<MemberDto, "userId" | "role">,
  hasPort: boolean,
): string | undefined {
  if (canChangeMemberStatus(me, member)) return undefined
  if (!workspacePermissions(me).isAdmin) return "membersReadOnly"
  if (isSelf(me, member)) return "membersStatusSelfHint"
  if (isProtectedOwner(me, member)) return "membersStatusProtectedOwner"
  if (!scopeAllows(me, "member.setStatus")) return "membersStatusForbidden"
  return hasPort ? undefined : "membersStatusNoPort"
}

/**
 * Whether the caller may see a member's full email address.
 * Owners/admins with identity.manageAny and the member themself see it; others
 * only get the masked form derived on the client.
 * @param me - caller identity.
 * @param member - target member.
 * @returns whether the full address is visible.
 */
export function showFullMemberEmail(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId">): boolean {
  if (me === undefined) return false
  if (me.userId === member.userId) return true
  return workspacePermissions(me).isAdmin && scopeAllows(me, "identity.manageAny")
}

/**
 * Mask an email address for callers who may not see the full address.
 * @param email - raw email address.
 * @returns masked address such as `a***@example.com`.
 */
export function maskEmail(email: string): string {
  const at = email.indexOf("@")
  if (at <= 0) return "***"
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length <= 1) return `***@${domain}`
  return `${local.slice(0, 1)}***@${domain}`
}

/**
 * Render a member's email according to the caller's visibility.
 * @param me - caller identity.
 * @param member - target member carrying the email.
 * @returns the full or masked address.
 */
export function visibleEmail(me: WhoAmIDto | undefined, member: Pick<MemberDto, "userId" | "email">): string {
  return showFullMemberEmail(me, member) ? member.email : maskEmail(member.email)
}

/**
 * Dictionary key of one-line role guidance.
 * @param role - member role name.
 * @returns locale key.
 */
export function roleHintKey(role: string): string {
  return ROLE_HINT_KEYS[role] ?? ROLE_HINT_KEYS["member"]!
}

/**
 * Dictionary key of the human-readable channel participation role.
 * @param role - channel participant role (`worker`, `observer`, `owner`).
 * @returns locale key.
 */
export function accessRoleKey(role: string): string {
  return ACCESS_ROLE_KEYS[role] ?? ACCESS_ROLE_KEYS["worker"]!
}

/**
 * Dictionary key of the compact channel badge label.
 * @param role - channel participant role.
 * @returns locale key.
 */
export function channelBadgeRoleKey(role: string): string {
  if (role === "owner") return "membersAgentChannelRole_owner"
  return role === "observer" ? "membersAgentChannelRole_observer" : "membersAgentChannelRole_worker"
}

/**
 * Channel participation rows of one member.
 * @param memberId - member user id.
 * @param memberChannels - all visible rows.
 * @returns rows belonging to the member.
 */
export function channelsOf(memberId: string, memberChannels: readonly MemberChannelDto[]): readonly MemberChannelDto[] {
  return memberChannels.filter(row => row.memberId === memberId)
}

/**
 * Whether any channel row of one member has an online Worker.
 * @param memberChannels - member channel rows.
 * @returns whether a Worker is online.
 */
export function workerOnlineOf(memberChannels: readonly MemberChannelDto[]): boolean {
  return memberChannels.some(row => row.workerOnline === true)
}

/**
 * Whether one member should display a Worker presence badge.
 * @param member - target member.
 * @param memberChannels - target member's channel rows.
 * @returns whether to show Worker presence.
 */
export function showsWorker(member: Pick<MemberDto, "kind">, memberChannels: readonly MemberChannelDto[]): boolean {
  return member.kind === "agent" || memberChannels.some(row => row.workerRegistered === true)
}

/** Options for ordering the member directory. */
export interface MemberSortOptions {
  /** Caller id pinned first. */
  readonly selfId?: string
  /** All channel rows used to decide online Workers. */
  readonly memberChannels: readonly MemberChannelDto[]
}

/**
 * Compare two members for the directory: self first, then humans by role and
 * name, then Agents by online status and name. Returns 0 for equal keys so the
 * caller's sort stays stable.
 * @param a - first member.
 * @param b - second member.
 * @param options - caller id and channel rows.
 * @returns sort comparison.
 */
export function compareMembers(a: MemberDto, b: MemberDto, options: MemberSortOptions): number {
  const selfA = options.selfId !== undefined && a.userId === options.selfId
  const selfB = options.selfId !== undefined && b.userId === options.selfId
  if (selfA !== selfB) return selfA ? -1 : 1
  const categoryA = memberCategory(a)
  const categoryB = memberCategory(b)
  if (categoryA !== categoryB) return categoryA === "human" ? -1 : 1
  if (categoryA === "human") {
    const rankDiff = roleRank(a.role) - roleRank(b.role)
    if (rankDiff !== 0) return rankDiff
  } else {
    const onlineA = workerOnlineOf(channelsOf(a.userId, options.memberChannels))
    const onlineB = workerOnlineOf(channelsOf(b.userId, options.memberChannels))
    if (onlineA !== onlineB) return onlineA ? -1 : 1
  }
  return a.name.localeCompare(b.name)
}

/**
 * Return a new, stably sorted member array.
 * @param members - loaded members.
 * @param options - caller id and channel rows.
 * @returns sorted members.
 */
export function sortMembers(members: readonly MemberDto[], options: MemberSortOptions): readonly MemberDto[] {
  return [...members].sort((a, b) => compareMembers(a, b, options))
}

/**
 * Sort Bot projections by display name.
 * @param bots - loaded Bot summaries.
 * @returns sorted Bot summaries.
 */
export function sortBots(bots: readonly MemberBotSummary[]): readonly MemberBotSummary[] {
  return [...bots].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Normalize a search query for case-insensitive matching.
 * @param query - raw input.
 * @returns trimmed lower-case query.
 */
export function normalizeQuery(query: string): string {
  return query.trim().toLocaleLowerCase()
}

/** Input for matching one member against the search box. */
export interface MemberQueryInput {
  readonly member: MemberDto
  readonly channels: readonly MemberChannelDto[]
  readonly query: string
  readonly t: Translate
  readonly emailVisible: boolean
}

/**
 * Whether one member matches the directory search query. Matches name, role
 * copy, Agent label, visible channel names, runtime and (when visible) email.
 * @param input - member, channels, query, dictionary and email visibility.
 * @returns whether the member stays visible.
 */
export function matchesMemberQuery(input: MemberQueryInput): boolean {
  const needle = normalizeQuery(input.query)
  if (needle === "") return true
  const { member, channels, t } = input
  const values: string[] = [
    member.name,
    t(`membersRole_${member.role}`),
    t(roleHintKey(member.role)),
    ...(memberCategory(member) === "agent" ? [t("membersKindAgent")] : []),
    ...channels.flatMap(row => [
      row.channelName,
      ...(row.workerRuntime === undefined ? [] : [row.workerRuntime]),
    ]),
    ...(input.emailVisible ? [member.email] : []),
  ]
  return values.some(value => normalizeQuery(value).includes(needle))
}

/**
 * Whether one Bot projection matches the search query.
 * @param bot - Bot summary.
 * @param query - raw search input.
 * @param t - dictionary lookup.
 * @returns whether the Bot stays visible.
 */
export function matchesBotQuery(bot: MemberBotSummary, query: string, t: Translate): boolean {
  const needle = normalizeQuery(query)
  if (needle === "") return true
  const values = [bot.name, bot.purpose ?? "", t("membersCategory_bot")]
  return values.some(value => normalizeQuery(value).includes(needle))
}

/** Counts shown on the segmented filter control. */
export interface DirectoryCounts {
  readonly all: number
  readonly human: number
  readonly agent: number
  readonly bot: number
}

/**
 * Count members and Bots per category before search filtering.
 * @param members - loaded members.
 * @param bots - loaded Bot projections, when the source exposes them.
 * @returns per-category counts.
 */
export function directoryCounts(members: readonly MemberDto[], bots: readonly MemberBotSummary[] | undefined): DirectoryCounts {
  let human = 0
  let agent = 0
  for (const member of members) {
    if (memberCategory(member) === "agent") agent += 1
    else human += 1
  }
  const bot = bots?.length ?? 0
  return { all: human + agent + bot, human, agent, bot }
}

/**
 * Format a relative "last active" label with clear boundaries.
 * @param at - epoch milliseconds, or undefined when no activity was recorded.
 * @param now - current epoch milliseconds.
 * @param t - dictionary lookup.
 * @returns localized label.
 */
export function formatRelativeTime(at: number | undefined, now: number, t: Translate): string {
  if (at === undefined) return t("membersLastActiveNone")
  const diff = Math.max(0, now - at)
  if (diff < 60_000) return t("membersTimeNow")
  if (diff < 3_600_000) return t("membersTimeMinutes", { count: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t("membersTimeHours", { count: Math.floor(diff / 3_600_000) })
  return t("membersTimeDays", { count: Math.floor(diff / 86_400_000) })
}

/**
 * Format an instant as a local calendar date (`YYYY-MM-DD`).
 * @param at - epoch milliseconds, or undefined when unknown.
 * @returns formatted local date, or an empty string when unknown.
 */
export function formatCalendarDate(at: number | undefined): string {
  if (at === undefined) return ""
  const date = new Date(at)
  const year = String(date.getFullYear()).padStart(4, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

const ACTIVITY_EVENT_KEYS: Readonly<Record<string, string>> = {
  "member/role-changed": "membersActivityEvent_roleChanged",
  "member/token-issued": "membersActivityEvent_tokenIssued",
  "token/issued": "membersActivityEvent_tokenIssued",
  "token/revoked": "membersActivityEvent_tokenRevoked",
  "token/rotated": "membersActivityEvent_tokenRotated",
  "member/status-changed": "membersActivityEvent_statusChanged",
  "account/status-changed": "membersActivityEvent_statusChanged",
  "member/registered": "membersActivityEvent_registered",
  "agent/registered": "membersActivityEvent_registered",
  "member/removed": "membersActivityEvent_removed",
  "password/changed": "membersActivityEvent_passwordChanged",
  "password/reset": "membersActivityEvent_passwordReset",
  "session/revoked": "membersActivityEvent_sessionRevoked",
  "session/revoked-all": "membersActivityEvent_sessionRevoked",
  "external-identity/linked": "membersActivityEvent_identityLinked",
  "external-identity/unlinked": "membersActivityEvent_identityUnlinked",
}

/**
 * Dictionary key of one safe member activity event sentence; unknown events
 * fall back to a generic account-update sentence.
 * @param event - activity event name from the profile DTO.
 * @returns locale key.
 */
export function activityEventKey(event: string): string {
  return ACTIVITY_EVENT_KEYS[event] ?? "membersActivityEvent_unknown"
}

/**
 * Dictionary key of the plain-language description for one token scope.
 * @param scope - scope from `TOKEN_SCOPES` or an unknown custom value.
 * @returns locale key, falling back to a generic description.
 */
export function tokenScopeDescKey(scope: string): string {
  return (TOKEN_SCOPES as readonly string[]).includes(scope)
    ? `tokensScopeDesc_${scope}`
    : "tokensScopeDesc_unknown"
}
