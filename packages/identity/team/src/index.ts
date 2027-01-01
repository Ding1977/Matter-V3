/**
 * Team domain.
 *
 * A team is an organization-internal resource boundary: it owns a roster with
 * resource-level roles (`lead` / `member`) and a visibility (`workspace` or
 * `private`). Workspace roles remain the upper bound; team roles only narrow
 * what a member may do inside that team. Teams group resources through the
 * optional `teamId` carried by projects, work items and documents.
 *
 * @module @matter/team
 */

import { decideRequest } from "@matter/authorize"
import { hasResourceGrant } from "@matter/identity"
import {
  StorageError,
  type ActorContext,
  type DocumentRecord,
  type MatterDb,
  type MatterTransaction,
  type TeamMemberInsert,
  type TeamMemberRecord,
  type TeamRecord,
} from "@matter/storage"
import { TEAM_ROLES, TEAM_VISIBILITIES, type MemberRole, type TeamRole, type TeamVisibility } from "@matter/vocab"

/** Clock used for timestamps when the caller does not supply one. */
export type Clock = () => number

/** Options shared by team operations. */
export interface TeamOptions {
  /** Clock override. */
  readonly now?: Clock
}

/** One team with its roster. */
export interface TeamWithMembers {
  readonly team: TeamRecord
  readonly members: readonly TeamMemberRecord[]
}

/** Initial or replacement team member entry. */
export interface TeamMemberInput {
  readonly memberId: string
  readonly role: string
}

/** Create one team. */
export interface CreateTeamInput {
  /** Idempotent request id. */
  readonly requestId: string
  /** Display name, 1..100 characters. */
  readonly name: string
  /** Optional slug; derived from the name or id when omitted. */
  readonly slug?: string
  /** Visibility; defaults to `workspace`. */
  readonly visibility?: TeamVisibility
  /** Additional initial members beyond the creator lead. */
  readonly members?: readonly TeamMemberInput[]
}

/** Update one team. */
export interface UpdateTeamInput {
  readonly teamId: string
  readonly patch: {
    readonly name?: string
    readonly slug?: string
    readonly visibility?: TeamVisibility
  }
}

/** Replace one team's roster. */
export interface SetTeamMembersInput {
  readonly teamId: string
  readonly members: readonly TeamMemberInput[]
}

/** Caller context used for team visibility and scope checks. */
export interface TeamAccessContext {
  /** Owning workspace. */
  readonly workspaceId: string
  /** Account id of the acting member. */
  readonly userId: string
  /** Workspace role, the upper bound for authorization and visibility. */
  readonly role: MemberRole
}

const CREATE_SCOPE = "team.create"
const MAX_NAME = 100
const MAX_SLUG = 64
const MAX_MEMBERS = 200
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/**
 * Whether a caller may see one team.
 *
 * Workspace owner/admin see every team. A `workspace`-visible team is visible to
 * every workspace member; a `private` team is visible only to its roster.
 * @param team - team row.
 * @param memberRole - caller's team role, or undefined when not on the roster.
 * @param workspaceRole - caller's workspace role.
 * @returns whether the team is visible.
 */
export function teamVisible(
  team: TeamRecord,
  memberRole: TeamRole | undefined,
  workspaceRole: MemberRole,
): boolean {
  if (workspaceRole === "owner" || workspaceRole === "admin") return true
  return team.visibility === "workspace" || memberRole !== undefined
}

/**
 * Create a team and its initial roster.
 * @param db - database handle.
 * @param actor - acting member.
 * @param input - name, optional slug/visibility/members and request id.
 * @param options - clock override.
 * @returns the created or replayed team.
 */
export function createTeam(
  db: MatterDb,
  actor: ActorContext,
  input: CreateTeamInput,
  options: TeamOptions = {},
): TeamWithMembers {
  const now = options.now ?? Date.now
  requireRequestId(input.requestId)
  const name = requireName(input.name)
  const visibility = requireVisibility(input.visibility ?? "workspace")
  return db.transaction((tx) => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) {
      return readTeam(tx, actor.workspaceId, JSON.parse(cached) as string)
    }
    const at = now()
    assertMemberKnown(tx, actor.workspaceId, actor.actorId)
    const id = `TEAM-${String(tx.sequences.next("team"))}`
    const slug = resolveSlug(tx, actor.workspaceId, input.slug, name, id)
    const members = normalizeMembers(tx, actor.workspaceId, input.members ?? [], actor.actorId)
    const roster = ensureLead(mergeCreator(members, actor.actorId))
    tx.teams.insert({
      id,
      workspaceId: actor.workspaceId,
      name,
      slug,
      visibility,
      createdBy: actor.actorId,
      createdAt: at,
    })
    tx.teamMembers.replace(id, roster, actor.actorId, at)
    emitTeam(tx, "team/created", id, actor, at, { teamId: id, name, visibility, slug, createdBy: actor.actorId })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(id), at)
    return readTeam(tx, actor.workspaceId, id)
  })
}

/**
 * Read one team with its roster, regardless of visibility.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param teamId - team id.
 * @returns the team and roster.
 * @throws StorageError `storage/not-found` when the team is absent or in another workspace.
 */
export function getTeam(db: MatterDb, workspaceId: string, teamId: string): TeamWithMembers {
  return db.read(tx => readTeam(tx, workspaceId, teamId))
}

/**
 * List a workspace's teams with rosters.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param options - include archived teams when true.
 * @returns teams in creation order.
 */
export function listTeams(
  db: MatterDb,
  workspaceId: string,
  options: { readonly includeArchived?: boolean } = {},
): readonly TeamWithMembers[] {
  return db.read((tx) => {
    const rows = tx.teams.list(workspaceId, options.includeArchived === true ? { includeArchived: true } : {})
    return rows.map(team => ({ team, members: tx.teamMembers.list(team.id) }))
  })
}

/**
 * List teams visible to one caller, with rosters.
 * @param db - database handle.
 * @param ctx - workspace, account and workspace role.
 * @param options - include archived teams when true.
 * @returns visible teams in creation order.
 */
export function listVisibleTeams(
  db: MatterDb,
  ctx: TeamAccessContext,
  options: { readonly includeArchived?: boolean } = {},
): readonly TeamWithMembers[] {
  return db.read((tx) => {
    const rows = tx.teams.list(ctx.workspaceId, options.includeArchived === true ? { includeArchived: true } : {})
    return rows.flatMap((team) => {
      const members = tx.teamMembers.list(team.id)
      const role = members.find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined
      return teamVisible(team, role, ctx.role) ? [{ team, members }] : []
    })
  })
}

/**
 * Read one team if it is visible to the caller.
 * @param db - database handle.
 * @param ctx - workspace, account and workspace role.
 * @param teamId - team id.
 * @returns the team and roster, or `undefined` when absent or invisible.
 */
export function getVisibleTeam(db: MatterDb, ctx: TeamAccessContext, teamId: string): TeamWithMembers | undefined {
  return db.read((tx) => {
    const team = tx.teams.get(teamId)
    if (team === undefined || team.workspaceId !== ctx.workspaceId) return undefined
    const members = tx.teamMembers.list(team.id)
    const role = members.find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined
    return teamVisible(team, role, ctx.role) ? { team, members } : undefined
  })
}

/**
 * Whether one resource's optional team attribution is visible to the caller.
 * Resources without a team id stay visible; missing or cross-workspace teams are not.
 * @param db - database handle.
 * @param ctx - workspace, account and workspace role.
 * @param teamId - optional team id from the resource row.
 * @returns whether the resource may be shown.
 */
export function teamScopeVisible(db: MatterDb, ctx: TeamAccessContext, teamId: string | undefined): boolean {
  if (teamId === undefined) return true
  return db.read((tx) => {
    const team = tx.teams.get(teamId)
    if (team === undefined || team.workspaceId !== ctx.workspaceId) return false
    const memberRole = tx.teamMembers.list(teamId).find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined
    return teamVisible(team, memberRole, ctx.role)
  })
}

/**
 * Whether an event's entity belongs to a team scope visible to the caller.
 * Unknown entity families and missing rows stay visible; team-scoped rows are
 * filtered by the same visibility rules as team reads.
 * @param db - database handle.
 * @param ctx - workspace, account and workspace role.
 * @param entityKind - event entity kind.
 * @param entityId - event entity id.
 * @returns whether the event may be delivered.
 */
/** Caller facts for one document visibility decision. */
export interface DocumentViewer {
  /** Workspace the caller acts in. */
  readonly workspaceId: string
  /** Account id used for team predicates and per-resource grants. */
  readonly userId: string
  /** Workspace role. */
  readonly role: MemberRole
  /** Non-empty token scopes; absent means the full role. */
  readonly scopes?: readonly string[]
}

/**
 * Whether one caller may read one document row: the role-matrix action for the
 * row's visibility, an explicit `document.viewPrivate` grant for private rows,
 * and the team scope the row belongs to.
 * @param db - database handle.
 * @param viewer - resolved caller facts.
 * @param document - document row.
 * @returns whether the caller may read the row.
 */
export function documentVisible(db: MatterDb, viewer: DocumentViewer, document: DocumentRecord): boolean {
  if (document.workspaceId !== viewer.workspaceId) return false
  const action = document.visibility === "private" ? "document.viewPrivate" : "resource.view"
  const granted = document.visibility === "private"
    && hasResourceGrant(db, {
      workspaceId: document.workspaceId,
      resourceKind: "document",
      resourceId: document.id,
      memberId: viewer.userId,
      action: "document.viewPrivate",
    })
  return decideRequest({
    role: viewer.role,
    action,
    ...(viewer.scopes === undefined ? {} : { scopes: viewer.scopes }),
    ...(granted ? { granted: true } : {}),
  }).allowed && teamScopeVisible(db, { workspaceId: viewer.workspaceId, userId: viewer.userId, role: viewer.role }, document.teamId)
}

export function entityTeamVisible(db: MatterDb, ctx: TeamAccessContext, entityKind: string, entityId: string): boolean {
  if (entityKind !== "project" && entityKind !== "issue" && entityKind !== "document" && entityKind !== "team") return true
  return db.read((tx) => {
    if (entityKind === "team") {
      const team = tx.teams.get(entityId)
      if (team === undefined || team.workspaceId !== ctx.workspaceId) return false
      const memberRole = tx.teamMembers.list(entityId).find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined
      return teamVisible(team, memberRole, ctx.role)
    }
    const record = entityKind === "project"
      ? tx.projects.get(entityId)
      : entityKind === "issue"
        ? tx.issues.get(entityId)
        : tx.documents.get(entityId)
    if (record === undefined || record.workspaceId !== ctx.workspaceId) return true
    if (record.teamId === undefined) return true
    const team = tx.teams.get(record.teamId)
    if (team === undefined || team.workspaceId !== ctx.workspaceId) return false
    const memberRole = tx.teamMembers.list(team.id).find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined
    return teamVisible(team, memberRole, ctx.role)
  })
}

/**
 * Look up one caller's team role.
 * @param db - database handle.
 * @param teamId - team id.
 * @param memberId - account id.
 * @returns the team role, or `undefined` when not on the roster.
 */
export function teamRoleOf(db: MatterDb, teamId: string, memberId: string): TeamRole | undefined {
  return db.read(tx => tx.teamMembers.list(teamId).find(member => member.memberId === memberId)?.role as TeamRole | undefined)
}

/**
 * Update one team's metadata.
 * @param db - database handle.
 * @param actor - acting member.
 * @param input - team id and metadata patch.
 * @param options - clock override.
 * @returns the updated team and roster.
 */
export function updateTeam(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateTeamInput,
  options: TeamOptions = {},
): TeamWithMembers {
  const now = options.now ?? Date.now
  return db.transaction((tx) => {
    const current = requireTeam(tx, actor.workspaceId, input.teamId)
    requireLive(current)
    const name = input.patch.name === undefined ? current.name : requireName(input.patch.name)
    const visibility = input.patch.visibility === undefined
      ? requireVisibility(current.visibility)
      : requireVisibility(input.patch.visibility)
    const slug = input.patch.slug === undefined
      ? current.slug
      : requireSlug(input.patch.slug)
    if (slug !== current.slug && tx.teams.findBySlug(actor.workspaceId, slug) !== undefined) {
      throw new StorageError("storage/conflict", `team slug already exists: ${slug}`)
    }
    tx.teams.update(input.teamId, { name, slug, visibility }, now())
    emitTeam(tx, "team/changed", input.teamId, actor, now(), { teamId: input.teamId, name, visibility, slug })
    return readTeam(tx, actor.workspaceId, input.teamId)
  })
}

/**
 * Replace one team's roster.
 * @param db - database handle.
 * @param actor - acting member.
 * @param input - team id and complete replacement roster.
 * @param options - clock override.
 * @returns the updated team and roster.
 */
export function setTeamMembers(
  db: MatterDb,
  actor: ActorContext,
  input: SetTeamMembersInput,
  options: TeamOptions = {},
): TeamWithMembers {
  const now = options.now ?? Date.now
  return db.transaction((tx) => {
    const current = requireTeam(tx, actor.workspaceId, input.teamId)
    requireLive(current)
    const before = tx.teamMembers.list(input.teamId)
    const members = normalizeMembers(tx, actor.workspaceId, input.members, actor.actorId)
    const roster = ensureLead(members)
    tx.teamMembers.replace(input.teamId, roster, actor.actorId, now())
    emitTeam(tx, "team/changed", input.teamId, actor, now(), {
      teamId: input.teamId,
      members: { from: before.map(row => row.memberId), to: roster.map(row => row.memberId) },
    })
    return readTeam(tx, actor.workspaceId, input.teamId)
  })
}

/**
 * Archive one team.
 * @param db - database handle.
 * @param actor - acting member.
 * @param input - team id.
 * @param options - clock override.
 * @returns the archived team.
 */
export function archiveTeam(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly teamId: string },
  options: TeamOptions = {},
): TeamWithMembers {
  const now = options.now ?? Date.now
  return db.transaction((tx) => {
    const current = requireTeam(tx, actor.workspaceId, input.teamId)
    if (current.archivedAt !== undefined) throw new StorageError("storage/conflict", `team ${current.id} is already archived`)
    const at = now()
    tx.teams.update(input.teamId, { archivedAt: at }, at)
    emitTeam(tx, "team/archived", input.teamId, actor, at, { teamId: input.teamId })
    return readTeam(tx, actor.workspaceId, input.teamId)
  })
}

/**
 * Restore one archived team.
 * @param db - database handle.
 * @param actor - acting member.
 * @param input - team id.
 * @param options - clock override.
 * @returns the restored team.
 */
export function unarchiveTeam(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly teamId: string },
  options: TeamOptions = {},
): TeamWithMembers {
  const now = options.now ?? Date.now
  return db.transaction((tx) => {
    const current = requireTeam(tx, actor.workspaceId, input.teamId)
    if (current.archivedAt === undefined) throw new StorageError("storage/conflict", `team ${current.id} is not archived`)
    const at = now()
    tx.teams.update(input.teamId, { archivedAt: null }, at)
    emitTeam(tx, "team/unarchived", input.teamId, actor, at, { teamId: input.teamId })
    return readTeam(tx, actor.workspaceId, input.teamId)
  })
}

/**
 * Require that a resource's team attribution belongs to the workspace and is live.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param teamId - candidate team id, or undefined/null for no team.
 * @returns whether the team attribution is valid.
 */
export function teamAssignable(
  tx: MatterTransaction,
  workspaceId: string,
  teamId: string | undefined,
): boolean {
  if (teamId === undefined) return true
  const team = tx.teams.get(teamId)
  return team !== undefined && team.workspaceId === workspaceId && team.archivedAt === undefined
}

/**
 * Require a valid team attribution, throwing when the team is missing, archived or foreign.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param teamId - candidate team id, when set.
 */
export function assertTeamAssignable(
  tx: MatterTransaction,
  workspaceId: string,
  teamId: string | undefined,
): void {
  if (teamId === undefined) return
  if (!teamAssignable(tx, workspaceId, teamId)) {
    throw new StorageError("storage/invalid-request", `team ${teamId} is not a live team in ${workspaceId}`)
  }
}

/**
 * Read one team from an open transaction.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param teamId - team id.
 * @returns the team and roster.
 */
function readTeam(tx: MatterTransaction, workspaceId: string, teamId: string): TeamWithMembers {
  const team = requireTeam(tx, workspaceId, teamId)
  return { team, members: tx.teamMembers.list(teamId) }
}

/**
 * Require a team in the workspace.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param teamId - team id.
 * @returns the row.
 */
function requireTeam(tx: MatterTransaction, workspaceId: string, teamId: string): TeamRecord {
  const team = tx.teams.get(teamId)
  if (team === undefined || team.workspaceId !== workspaceId) {
    throw new StorageError("storage/not-found", `no team ${teamId} in ${workspaceId}`)
  }
  return team
}

/**
 * Refuse writes on archived teams.
 * @param team - team row.
 */
function requireLive(team: TeamRecord): void {
  if (team.archivedAt !== undefined) {
    throw new StorageError("storage/conflict", `team ${team.id} is archived`)
  }
}

/**
 * Validate a request id.
 * @param requestId - client-supplied id.
 */
function requireRequestId(requestId: string): void {
  if (requestId.trim() === "") throw new StorageError("storage/invalid-request", "requestId must not be blank")
}

/**
 * Validate a team name.
 * @param value - raw name.
 * @returns trimmed name.
 */
function requireName(value: string): string {
  const name = value.trim()
  if (name === "" || name.length > MAX_NAME) {
    throw new StorageError("storage/invalid-request", `team name must be 1..${String(MAX_NAME)} characters`)
  }
  return name
}

/**
 * Validate a team visibility.
 * @param value - raw visibility.
 * @returns the accepted visibility.
 */
function requireVisibility(value: string): TeamVisibility {
  if (!(TEAM_VISIBILITIES as readonly string[]).includes(value)) {
    throw new StorageError("storage/invalid-request", `unknown team visibility: ${value}`)
  }
  return value as TeamVisibility
}

/**
 * Validate a team slug.
 * @param value - raw slug.
 * @returns normalized slug.
 */
function requireSlug(value: string): string {
  const slug = value.trim().toLowerCase()
  if (slug === "" || slug.length > MAX_SLUG || !SLUG_PATTERN.test(slug)) {
    throw new StorageError("storage/invalid-request", `team slug must match ${SLUG_PATTERN.source}`)
  }
  return slug
}

/**
 * Resolve an explicit or derived unique team slug.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param explicit - caller-supplied slug, when any.
 * @param name - display name.
 * @param id - allocated team id used as fallback suffix.
 * @returns unique slug.
 */
function resolveSlug(tx: MatterTransaction, workspaceId: string, explicit: string | undefined, name: string, id: string): string {
  if (explicit !== undefined) {
    const slug = requireSlug(explicit)
    if (tx.teams.findBySlug(workspaceId, slug) !== undefined) {
      throw new StorageError("storage/conflict", `team slug already exists: ${slug}`)
    }
    return slug
  }
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SLUG) || `team-${id.toLowerCase()}`
  const candidate = base === "" ? `team-${id.toLowerCase()}` : base
  if (tx.teams.findBySlug(workspaceId, candidate) === undefined) return requireSlug(candidate)
  const suffix = `-${id.toLowerCase()}`
  return requireSlug(`${candidate.slice(0, MAX_SLUG - suffix.length)}${suffix}`)
}

/**
 * Validate and dedupe member inputs.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param inputs - raw members.
 * @param actorId - actor id for membership checks.
 * @returns normalized roster entries.
 */
function normalizeMembers(
  tx: MatterTransaction,
  workspaceId: string,
  inputs: readonly TeamMemberInput[],
  _actorId: string,
): readonly TeamMemberInsert[] {
  if (inputs.length > MAX_MEMBERS) {
    throw new StorageError("storage/invalid-request", `team roster exceeds ${String(MAX_MEMBERS)} members`)
  }
  const seen = new Map<string, TeamRole>()
  for (const input of inputs) {
    const memberId = input.memberId.trim()
    if (memberId === "") throw new StorageError("storage/invalid-request", "team memberId must not be blank")
    if (!(TEAM_ROLES as readonly string[]).includes(input.role)) {
      throw new StorageError("storage/invalid-request", `unknown team role: ${input.role}`)
    }
    if (seen.has(memberId)) throw new StorageError("storage/invalid-request", `duplicate team member ${memberId}`)
    assertMemberKnown(tx, workspaceId, memberId)
    seen.set(memberId, input.role as TeamRole)
  }
  return [...seen.entries()].map(([memberId, role]) => ({ memberId, role }))
}

/**
 * Ensure the creator is on the roster as a lead.
 * @param members - normalized members.
 * @param creatorId - creator account id.
 * @returns roster with creator included.
 */
function mergeCreator(members: readonly TeamMemberInsert[], creatorId: string): readonly TeamMemberInsert[] {
  const existing = members.find(member => member.memberId === creatorId)
  if (existing !== undefined) return members.map(member => member.memberId === creatorId ? { ...member, role: "lead" } : member)
  return [{ memberId: creatorId, role: "lead" }, ...members]
}

/**
 * Require at least one lead on a roster.
 * @param members - normalized members.
 * @returns the roster.
 */
function ensureLead(members: readonly TeamMemberInsert[]): readonly TeamMemberInsert[] {
  if (!members.some(member => member.role === "lead")) {
    throw new StorageError("storage/invalid-request", "team roster needs at least one lead")
  }
  return members
}

/**
 * Require that a member belongs to the workspace.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param memberId - candidate account id.
 */
function assertMemberKnown(tx: MatterTransaction, workspaceId: string, memberId: string): void {
  if (!tx.workspaces.listMembers(workspaceId).some(member => member.userId === memberId)) {
    throw new StorageError("storage/invalid-request", `member ${memberId} does not belong to workspace ${workspaceId}`)
  }
}

/**
 * Append one activity row and one outbox event for a team mutation.
 * @param tx - open transaction.
 * @param type - event name.
 * @param teamId - team id.
 * @param actor - acting member.
 * @param at - instant.
 * @param payload - summary payload.
 */
function emitTeam(
  tx: MatterTransaction,
  type: string,
  teamId: string,
  actor: ActorContext,
  at: number,
  payload: Readonly<Record<string, unknown>>,
): void {
  tx.activity.append({
    entityKind: "team",
    entityId: teamId,
    event: type,
    actorId: actor.actorId,
    at,
    payload,
    uid: `${type}:${teamId}:${String(at)}:${String(tx.outbox.head() + 1)}`,
  })
  tx.outbox.append({
    type,
    entityKind: "team",
    entityId: teamId,
    actorId: actor.actorId,
    at,
    payload,
  })
}
