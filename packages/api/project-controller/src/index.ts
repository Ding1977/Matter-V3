/**
 * Project Remote contract and orchestration.
 *
 * @module @matter/project-controller
 */

export { toProjectDto, type CreateProjectRequest, type ProjectDto, type UpdateProjectRequest } from "./dto.ts"
export { ProjectService, type ProjectCaller } from "./service.ts"
export { ProjectRemoteService, type CallerResolver } from "./remote.ts"
