/**
 * Remote surface for workspace teams.
 *
 * @module @matter/team-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { MatterRemoteError } from "@matter/matter-http-client"
import type { CreateTeamRequest, SetTeamMembersRequest, TeamDto, TeamListOptions, UpdateTeamRequest } from "./dto.ts"
import { teamFailureOf } from "./errors.ts"
import type { TeamBackend, TeamCaller } from "./service.ts"

/** Resolves who is calling, per invocation. */
export type TeamCallerResolver = (invocation: Context["invocation"]) => TeamCaller | undefined

/** Remote namespace for teams. */
export class TeamRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - team orchestration backend.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: TeamBackend,
    private readonly resolveCaller: TeamCallerResolver,
  ) {
    super(ctx, "matterTeams")
  }

  private caller(): TeamCaller | undefined {
    try {
      return this.resolveCaller(this.ctx.invocation)
    } catch {
      return undefined
    }
  }

  private denial(): Promise<never> {
    return Promise.reject(new RemoteError("team/forbidden" as never, "unknown or missing principal", {} as never))
  }

  /**
   * List visible teams.
   * @param options - include archived teams when true.
   * @returns teams with rosters.
   */
  @Remote("list")
  async list(options: TeamListOptions): Promise<readonly TeamDto[]> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.list(caller, options))
  }

  /**
   * Read one team.
   * @param teamId - team id.
   * @returns the team with its roster.
   */
  @Remote("get")
  async get(teamId: string): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.get(caller, teamId))
  }

  /**
   * Create one team.
   * @param request - request id, name and optional slug/visibility/members.
   * @returns the created team.
   */
  @Remote("create")
  async create(request: CreateTeamRequest): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.create(caller, request))
  }

  /**
   * Update one team's metadata.
   * @param request - team id and metadata patch.
   * @returns the updated team.
   */
  @Remote("update")
  async update(request: UpdateTeamRequest): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.update(caller, request))
  }

  /**
   * Replace one team's roster.
   * @param request - team id and complete replacement roster.
   * @returns the updated team.
   */
  @Remote("setMembers")
  async setMembers(request: SetTeamMembersRequest): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.setMembers(caller, request))
  }

  /**
   * Archive one team.
   * @param teamId - team id.
   * @returns the archived team.
   */
  @Remote("archive")
  async archive(teamId: string): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.archive(caller, teamId))
  }

  /**
   * Restore one archived team.
   * @param teamId - team id.
   * @returns the restored team.
   */
  @Remote("unarchive")
  async unarchive(teamId: string): Promise<TeamDto> {
    const caller = this.caller()
    if (caller === undefined) return this.denial()
    return translate(() => this.service.unarchive(caller, teamId))
  }
}

/**
 * Run one team call and map failures to the Remote error shape.
 * @param run - backing call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const mapped = teamFailureOf(error)
    if (mapped !== undefined) {
      return Promise.reject(new RemoteError(mapped.code as never, mapped.message, mapped.details as never))
    }
    if (error instanceof MatterRemoteError) {
      return Promise.reject(new RemoteError(error.code as never, error.message, (error.details ?? {}) as never))
    }
    throw error
  }
}
