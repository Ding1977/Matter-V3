/**
 * Team orchestration used by the Remote surface.
 *
 * Enforces visibility on reads and the resource-level lead rule on writes
 * (owner/admin bypass, team leads manage their own team) before delegating to
 * `@matter/team`. Caller identity always comes from the transport principal.
 *
 * @module @matter/team-controller/service
 */

import { decideRequest } from "@matter/authorize"
import type { AsyncBackend } from "@matter/matter-http-client"
import type { ActorContext, MatterDb, TeamMemberRecord } from "@matter/storage"
import {
  archiveTeam,
  createTeam,
  getVisibleTeam,
  listVisibleTeams,
  setTeamMembers,
  teamRoleOf,
  unarchiveTeam,
  updateTeam,
  type TeamAccessContext,
} from "@matter/team"
import type { MemberRole, TeamRole, TeamVisibility } from "@matter/vocab"
import type {
  CreateTeamRequest,
  SetTeamMembersRequest,
  TeamDto,
  TeamListOptions,
  UpdateTeamRequest,
} from "./dto.ts"
import { TeamError } from "./errors.ts"

/** Acting principal for one team call. */
export interface TeamCaller {
  readonly actor: ActorContext
  /** Workspace role, the upper bound. */
  readonly role: MemberRole
  /** Non-empty personal token scopes; absent means the full role. */
  readonly scopes?: readonly string[]
}

/** Team orchestration over one database handle. */
export class TeamControllerService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
  ) {}

  private clock(): number {
    return this.now?.() ?? Date.now()
  }

  private selfId(caller: TeamCaller): string {
    if (caller.actor.kind === "member") return caller.actor.actorId
    const owner = this.db.read(tx => tx.workspaces.listMembers(caller.actor.workspaceId).find(member => member.role === "owner"))
    if (owner !== undefined) return owner.userId
    throw new TeamError("team/forbidden", `actor ${caller.actor.actorId} has no member account`)
  }

  private memberActor(caller: TeamCaller): ActorContext {
    return { kind: "member", actorId: this.selfId(caller), workspaceId: caller.actor.workspaceId }
  }

  private access(caller: TeamCaller): TeamAccessContext {
    return { workspaceId: caller.actor.workspaceId, userId: this.selfId(caller), role: caller.role }
  }

  private assertAction(caller: TeamCaller, action: "team.create" | "team.archive"): void {
    const decision = decideRequest({
      role: caller.role,
      action,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
    })
    if (!decision.allowed) {
      throw new TeamError("team/forbidden", decision.reason === "scope"
        ? `token scope may not ${action}`
        : `role ${caller.role} may not ${action}`)
    }
  }

  private assertManage(caller: TeamCaller, teamId: string): void {
    const ctx = this.access(caller)
    const visible = getVisibleTeam(this.db, ctx, teamId)
    if (visible === undefined) throw new TeamError("team/not-found", `no team ${teamId} in ${ctx.workspaceId}`)
    if (visible.team.archivedAt !== undefined) throw new TeamError("team/conflict", `team ${teamId} is archived`)
    const memberRole = visible.members.find(member => member.memberId === ctx.userId)?.role as TeamRole | undefined ?? null
    const decision = decideRequest({
      role: caller.role,
      action: "team.manageOwn",
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      resource: { kind: "team", role: memberRole },
    })
    if (!decision.allowed) {
      throw new TeamError("team/forbidden", decision.reason === "scope"
        ? "token scope may not team.manageOwn"
        : decision.reason === "resource-role"
          ? "only a team lead or a workspace owner/admin may manage this team"
          : `role ${caller.role} may not team.manageOwn`)
    }
  }

  /** List teams visible to the caller. */
  list(caller: TeamCaller, options: TeamListOptions = {}): readonly TeamDto[] {
    return listVisibleTeams(this.db, this.access(caller), options.includeArchived === true ? { includeArchived: true } : {})
      .map(row => toTeamDto(row.team, row.members))
  }

  /** Read one visible team. */
  get(caller: TeamCaller, teamId: string): TeamDto {
    const row = getVisibleTeam(this.db, this.access(caller), teamId)
    if (row === undefined) throw new TeamError("team/not-found", `no team ${teamId}`)
    return toTeamDto(row.team, row.members)
  }

  /** Create one team; owner/admin only. */
  create(caller: TeamCaller, request: CreateTeamRequest): TeamDto {
    this.assertAction(caller, "team.create")
    const row = createTeam(this.db, this.memberActor(caller), {
      requestId: request.requestId,
      name: request.name,
      ...(request.slug === undefined ? {} : { slug: request.slug }),
      ...(request.visibility === undefined ? {} : { visibility: request.visibility as TeamVisibility }),
      ...(request.members === undefined ? {} : { members: request.members }),
    }, this.now === undefined ? {} : { now: this.now })
    return toTeamDto(row.team, row.members)
  }

  /** Update one team's metadata; team lead or workspace owner/admin. */
  update(caller: TeamCaller, request: UpdateTeamRequest): TeamDto {
    this.assertManage(caller, request.teamId)
    const row = updateTeam(this.db, this.memberActor(caller), {
      teamId: request.teamId,
      patch: {
        ...(request.patch.name === undefined ? {} : { name: request.patch.name }),
        ...(request.patch.slug === undefined ? {} : { slug: request.patch.slug }),
        ...(request.patch.visibility === undefined ? {} : { visibility: request.patch.visibility as TeamVisibility }),
      },
    }, this.now === undefined ? {} : { now: this.now })
    return toTeamDto(row.team, row.members)
  }

  /** Replace one team's roster; team lead or workspace owner/admin. */
  setMembers(caller: TeamCaller, request: SetTeamMembersRequest): TeamDto {
    this.assertManage(caller, request.teamId)
    const row = setTeamMembers(this.db, this.memberActor(caller), request, this.now === undefined ? {} : { now: this.now })
    return toTeamDto(row.team, row.members)
  }

  /** Archive one team; workspace owner/admin only. */
  archive(caller: TeamCaller, teamId: string): TeamDto {
    this.assertAction(caller, "team.archive")
    const row = archiveTeam(this.db, this.memberActor(caller), { teamId }, this.now === undefined ? {} : { now: this.now })
    return toTeamDto(row.team, row.members)
  }

  /** Restore one archived team; workspace owner/admin only. */
  unarchive(caller: TeamCaller, teamId: string): TeamDto {
    this.assertAction(caller, "team.archive")
    const row = unarchiveTeam(this.db, this.memberActor(caller), { teamId }, this.now === undefined ? {} : { now: this.now })
    return toTeamDto(row.team, row.members)
  }
}

/** Backend port the Remote surface depends on; local service and HTTP adapter implement it. */
export type TeamBackend = AsyncBackend<Pick<TeamControllerService, keyof TeamControllerService>>

/**
 * Project one domain team and roster onto the wire shape.
 * @param team - stored team row.
 * @param members - stored roster rows.
 * @returns wire DTO.
 */
function toTeamDto(team: {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly visibility: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly archivedAt?: number
}, members: readonly TeamMemberRecord[]): TeamDto {
  return {
    id: team.id,
    workspaceId: team.workspaceId,
    name: team.name,
    slug: team.slug,
    visibility: team.visibility,
    createdBy: team.createdBy,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
    ...(team.archivedAt === undefined ? {} : { archivedAt: team.archivedAt }),
    members: members.map(member => ({
      memberId: member.memberId,
      role: member.role,
      addedBy: member.addedBy,
      addedAt: member.addedAt,
    })),
  }
}
