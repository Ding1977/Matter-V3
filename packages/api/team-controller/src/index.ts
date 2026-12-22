/**
 * Matter team Remote contract and orchestration.
 *
 * @module @matter/team-controller
 */

export type {
  CreateTeamRequest,
  SetTeamMembersRequest,
  TeamDto,
  TeamListOptions,
  TeamMemberDto,
  TeamMemberInputDto,
  UpdateTeamRequest,
} from "./dto.ts"
export { TeamControllerService, type TeamBackend, type TeamCaller } from "./service.ts"
export { TeamRemoteService, type TeamCallerResolver } from "./remote.ts"
export { identityOf } from "./caller.ts"
export { TeamError, teamFailureOf, type TeamFailure } from "./errors.ts"
