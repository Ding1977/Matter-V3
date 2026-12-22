/**
 * HTTP adapter for the project backend port.
 *
 * Each method forwards the same named parameters to the standalone Matter data
 * service and returns the typed DTO. Caller identity is carried by the
 * configured personal token, not by the local actor argument.
 *
 * @module @matter/project-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
import type {
  AddProjectLinkRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  CreateSavedViewRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  DeleteSavedViewRequest,
  GetProjectActivityRequest,
  ListSavedViewsRequest,
  ProjectActivityPageDto,
  ProjectDto,
  ProjectExternalLinkDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectTrashRequest,
  ProjectUpdateDto,
  ProjectUpdateEditorDto,
  ReorderMilestonesRequest,
  ReorderSavedViewsRequest,
  SavedViewDto,
  SetProjectMembersRequest,
  UnarchiveProjectRequest,
  UpdateMilestoneContentRequest,
  UpdateMilestoneRequest,
  UpdateProjectRequest,
  UpdateProjectUpdateRequest,
  UpdateSavedViewRequest,
  ArchiveProjectRequest,
} from "./dto.ts"
import type { ProjectBackend, ProjectCaller } from "./service.ts"

/** Remote implementation of {@link ProjectBackend} over HTTP. */
export class ProjectRemoteBackend implements ProjectBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterProjects/${method}`, args)
  }

  list(_caller: ProjectCaller, options: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean } = {}): Promise<readonly ProjectDto[]> {
    return this.call("list", { options })
  }

  get(_caller: ProjectCaller, projectId: string): Promise<ProjectDto> {
    return this.call("get", { projectId })
  }

  create(_caller: ProjectCaller, input: CreateProjectRequest): Promise<ProjectDto> {
    return this.call("create", { request: input })
  }

  update(_caller: ProjectCaller, input: UpdateProjectRequest): Promise<ProjectDto> {
    return this.call("update", { request: input })
  }

  setMembers(_caller: ProjectCaller, input: SetProjectMembersRequest): Promise<ProjectDto> {
    return this.call("setMembers", { request: input })
  }

  archive(_caller: ProjectCaller, input: ArchiveProjectRequest): Promise<ProjectDto> {
    return this.call("archive", { request: input })
  }

  unarchive(_caller: ProjectCaller, input: UnarchiveProjectRequest): Promise<ProjectDto> {
    return this.call("unarchive", { request: input })
  }

  trash(_caller: ProjectCaller, input: ProjectTrashRequest): Promise<ProjectDto> {
    return this.call("trash", { request: input })
  }

  restore(_caller: ProjectCaller, input: ProjectTrashRequest): Promise<ProjectDto> {
    return this.call("restore", { request: input })
  }

  purge(_caller: ProjectCaller, input: ProjectTrashRequest): Promise<ProjectDto> {
    return this.call("purge", { request: input })
  }

  listActivity(_caller: ProjectCaller, request: GetProjectActivityRequest): Promise<ProjectActivityPageDto> {
    return this.call("listActivity", { request })
  }

  listLinks(_caller: ProjectCaller, projectId: string): Promise<readonly ProjectExternalLinkDto[]> {
    return this.call("listLinks", { projectId })
  }

  addLink(_caller: ProjectCaller, request: AddProjectLinkRequest): Promise<ProjectExternalLinkDto> {
    return this.call("addLink", { request })
  }

  listViews(_caller: ProjectCaller, request: ListSavedViewsRequest): Promise<readonly SavedViewDto[]> {
    return this.call("listViews", { request })
  }

  createView(_caller: ProjectCaller, request: CreateSavedViewRequest): Promise<SavedViewDto> {
    return this.call("createView", { request })
  }

  updateView(_caller: ProjectCaller, request: UpdateSavedViewRequest): Promise<SavedViewDto> {
    return this.call("updateView", { request })
  }

  deleteView(_caller: ProjectCaller, request: DeleteSavedViewRequest): Promise<SavedViewDto> {
    return this.call("deleteView", { request })
  }

  reorderViews(_caller: ProjectCaller, request: ReorderSavedViewsRequest): Promise<readonly SavedViewDto[]> {
    return this.call("reorderViews", { request })
  }

  listMilestones(_caller: ProjectCaller, projectId: string): Promise<readonly ProjectMilestoneDto[]> {
    return this.call("listMilestones", { projectId })
  }

  createMilestone(_caller: ProjectCaller, request: CreateMilestoneRequest): Promise<ProjectMilestoneDto> {
    return this.call("createMilestone", { request })
  }

  getMilestoneForEditor(_caller: ProjectCaller, milestoneId: string): Promise<ProjectMilestoneEditorDto> {
    return this.call("getMilestoneForEditor", { milestoneId })
  }

  updateMilestone(_caller: ProjectCaller, request: UpdateMilestoneRequest): Promise<ProjectMilestoneDto> {
    return this.call("updateMilestone", { request })
  }

  updateMilestoneContent(_caller: ProjectCaller, request: UpdateMilestoneContentRequest): Promise<ProjectMilestoneDto> {
    return this.call("updateMilestoneContent", { request })
  }

  deleteMilestone(_caller: ProjectCaller, request: DeleteMilestoneRequest): Promise<ProjectMilestoneDto> {
    return this.call("deleteMilestone", { request })
  }

  reorderMilestones(_caller: ProjectCaller, request: ReorderMilestonesRequest): Promise<readonly ProjectMilestoneDto[]> {
    return this.call("reorderMilestones", { request })
  }

  listUpdates(_caller: ProjectCaller, projectId: string): Promise<readonly ProjectUpdateDto[]> {
    return this.call("listUpdates", { projectId })
  }

  getUpdateForEditor(_caller: ProjectCaller, updateId: string): Promise<ProjectUpdateEditorDto> {
    return this.call("getUpdateForEditor", { updateId })
  }

  createUpdate(_caller: ProjectCaller, request: CreateProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return this.call("createUpdate", { request })
  }

  updateUpdate(_caller: ProjectCaller, request: UpdateProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return this.call("updateUpdate", { request })
  }

  deleteUpdate(_caller: ProjectCaller, request: DeleteProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return this.call("deleteUpdate", { request })
  }
}
