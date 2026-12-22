/**
 * Wire shapes for teams.
 *
 * @module @matter/team-controller/dto
 */

/** One team roster entry. */
export interface TeamMemberDto {
  readonly memberId: string
  readonly role: string
  readonly addedBy: string
  readonly addedAt: number
}

/** One team with its roster. */
export interface TeamDto {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly visibility: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly archivedAt?: number
  readonly members: readonly TeamMemberDto[]
}

/** List options for teams. */
export interface TeamListOptions {
  readonly includeArchived?: boolean
}

/** One member input for team creation or roster replacement. */
export interface TeamMemberInputDto {
  readonly memberId: string
  readonly role: string
}

/** Create one team request. */
export interface CreateTeamRequest {
  readonly requestId: string
  readonly name: string
  readonly slug?: string
  readonly visibility?: string
  readonly members?: readonly TeamMemberInputDto[]
}

/** Update one team's metadata. */
export interface UpdateTeamRequest {
  readonly teamId: string
  readonly patch: {
    readonly name?: string
    readonly slug?: string
    readonly visibility?: string
  }
}

/** Replace one team's roster. */
export interface SetTeamMembersRequest {
  readonly teamId: string
  readonly members: readonly TeamMemberInputDto[]
}
