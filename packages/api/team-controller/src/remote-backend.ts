/**
 * HTTP adapter for the team backend port.
 *
 * @module @matter/team-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
import type { CreateTeamRequest, SetTeamMembersRequest, TeamDto, TeamListOptions, UpdateTeamRequest } from "./dto.ts"
import type { TeamBackend, TeamCaller } from "./service.ts"

/** Remote implementation of {@link TeamBackend} over HTTP. */
export class TeamRemoteBackend implements TeamBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterTeams/${method}`, args)
  }

  list(_caller: TeamCaller, options: TeamListOptions = {}): Promise<readonly TeamDto[]> {
    return this.call("list", { options })
  }
  get(_caller: TeamCaller, teamId: string): Promise<TeamDto> {
    return this.call("get", { teamId })
  }
  create(_caller: TeamCaller, request: CreateTeamRequest): Promise<TeamDto> {
    return this.call("create", { request })
  }
  update(_caller: TeamCaller, request: UpdateTeamRequest): Promise<TeamDto> {
    return this.call("update", { request })
  }
  setMembers(_caller: TeamCaller, request: SetTeamMembersRequest): Promise<TeamDto> {
    return this.call("setMembers", { request })
  }
  archive(_caller: TeamCaller, teamId: string): Promise<TeamDto> {
    return this.call("archive", { teamId })
  }
  unarchive(_caller: TeamCaller, teamId: string): Promise<TeamDto> {
    return this.call("unarchive", { teamId })
  }
}
