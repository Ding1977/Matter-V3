/**
 * Project Remote contract and orchestration.
 *
 * @module @matter/project-controller
 */

export {
  emptyProgress,
  toProjectDto,
  toProjectMilestoneDto,
  toProjectUpdateDto,
  type ArchiveProjectRequest,
  type CreateProjectRequest,
  type ProjectDto,
  type ProjectDtoReadModel,
  type ProjectProgressDto,
  type DeleteMilestoneRequest,
  type CreateMilestoneRequest,
  type CreateProjectUpdateRequest,
  type DeleteProjectUpdateRequest,
  type ProjectUpdateDto,
  type ProjectUpdateEditorDto,
  type UpdateProjectUpdateRequest,
  type ProjectMilestoneDto,
  type ProjectMilestoneEditorDto,
  type ReorderMilestonesRequest,
  type SetProjectMembersRequest,
  type UpdateMilestoneContentRequest,
  type UpdateMilestoneRequest,
  type UnarchiveProjectRequest,
  type UpdateProjectRequest,
} from "./dto.ts"
export { ProjectService, type ProjectCaller } from "./service.ts"
export { ProjectRemoteService, type CallerResolver } from "./remote.ts"
