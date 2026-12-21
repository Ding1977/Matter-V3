/**
 * Remote surface for projects.
 *
 * Every method resolves the acting principal from the transport, delegates to
 * {@link ProjectService}, and converts a domain failure into one stable Remote
 * code. No storage or rule logic lives here.
 *
 * @module @matter/project-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext } from "@matter/storage"
import type {
  AddProjectLinkRequest,
  ArchiveProjectRequest,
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
} from "./dto.ts"
import type { ProjectBackend } from "./service.ts"
import { projectFailureOf } from "./errors.ts"
import { MatterRemoteError } from "@matter/matter-http-client"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** The project revision the caller read is stale. */
    "project/conflict": { readonly projectId: string; readonly rev: number }
    /** No project carries that id in this workspace. */
    "project/not-found": { readonly projectId: string }
    /** The milestone revision or content revision the caller read is stale. */
    "project-milestone/conflict": { readonly milestoneId: string; readonly rev: number }
    /** No live milestone carries that id in this workspace. */
    "project-milestone/not-found": { readonly milestoneId: string }
    /** The project update revision or content revision the caller read is stale. */
    "project-update/conflict": { readonly updateId: string; readonly rev: number }
    /** No live project update carries that id in this workspace. */
    "project-update/not-found": { readonly updateId: string }
    /** The saved-view revision the caller read is stale. */
    "view/conflict": { readonly viewId: string; readonly rev: number }
    /** No live saved view carries that id in this workspace. */
    "view/not-found": { readonly viewId: string }
  }
}

/** Resolves who is calling. P3 always answers the deployment owner. */
export type CallerResolver = (invocation: Context["invocation"]) => ActorContext

/** Remote namespace for projects. */
export class ProjectRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - orchestration behind the surface.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: ProjectBackend,
    private readonly resolveCaller: CallerResolver,
  ) {
    super(ctx, "matterProjects")
  }

  /**
   * List projects in the caller's workspace.
   * @param options - archived projects are hidden unless `includeArchived` is true.
   * @returns projects in creation order.
   */
  @Remote("list")
  async list(options: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean }): Promise<readonly ProjectDto[]> {
    return translate(() => this.service.list({ actor: this.resolveCaller(this.ctx.invocation) }, options))
  }

  /**
   * Read one project.
   * @param projectId - project id.
   * @returns the project.
   */
  @Remote("get")
  async get(projectId: string): Promise<ProjectDto> {
    return translate(() => this.service.get({ actor: this.resolveCaller(this.ctx.invocation) }, projectId))
  }

  /**
   * Create a project.
   * @param request - request id, title, and optional fields.
   * @returns the created project.
   */
  @Remote("create")
  async create(request: CreateProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.create({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update a project.
   * @param request - project id, revision, and patch.
   * @returns the updated project.
   */
  @Remote("update")
  async update(request: UpdateProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.update({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * List live milestones of one project.
   * @param projectId - owning project.
   * @returns milestones with derived progress and state.
   */
  @Remote("listMilestones")
  async listMilestones(projectId: string): Promise<readonly ProjectMilestoneDto[]> {
    return translate(() => this.service.listMilestones({ actor: this.resolveCaller(this.ctx.invocation) }, projectId))
  }

  /**
   * Read one milestone's editable description.
   * @param milestoneId - milestone id.
   * @returns Markdown, serialized blocks and content revision.
   */
  @Remote("getMilestoneForEditor")
  async getMilestoneForEditor(milestoneId: string): Promise<ProjectMilestoneEditorDto> {
    return translate(() => this.service.getMilestoneForEditor({ actor: this.resolveCaller(this.ctx.invocation) }, milestoneId))
  }

  /**
   * Create one project milestone.
   * @param request - request id, project, title and optional fields.
   * @returns the created milestone.
   */
  @Remote("createMilestone")
  async createMilestone(request: CreateMilestoneRequest): Promise<ProjectMilestoneDto> {
    return translate(() => this.service.createMilestone({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update milestone metadata.
   * @param request - milestone id, baseRev and patch.
   * @returns the updated milestone.
   */
  @Remote("updateMilestone")
  async updateMilestone(request: UpdateMilestoneRequest): Promise<ProjectMilestoneDto> {
    return translate(() => this.service.updateMilestone({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Replace milestone description content.
   * @param request - milestone id, baseContentRev and one channel.
   * @returns the updated milestone.
   */
  @Remote("updateMilestoneContent")
  async updateMilestoneContent(request: UpdateMilestoneContentRequest): Promise<ProjectMilestoneDto> {
    return translate(() => this.service.updateMilestoneContent({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Delete a milestone and clear linked work items.
   * @param request - milestone id and baseRev.
   * @returns the deleted milestone row.
   */
  @Remote("deleteMilestone")
  async deleteMilestone(request: DeleteMilestoneRequest): Promise<ProjectMilestoneDto> {
    return translate(() => this.service.deleteMilestone({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Reorder all live milestones in one project.
   * @param request - project id and complete id order.
   * @returns milestones in the new order.
   */
  @Remote("reorderMilestones")
  async reorderMilestones(request: ReorderMilestonesRequest): Promise<readonly ProjectMilestoneDto[]> {
    return translate(() => this.service.reorderMilestones({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * List live progress updates of one project, newest first.
   * @param projectId - owning project.
   * @returns update DTOs with frozen snapshots.
   */
  @Remote("listUpdates")
  async listUpdates(projectId: string): Promise<readonly ProjectUpdateDto[]> {
    return translate(() => this.service.listUpdates({ actor: this.resolveCaller(this.ctx.invocation) }, projectId))
  }

  /**
   * Read one update's editable body.
   * @param updateId - update id.
   * @returns Markdown, serialized blocks and content revision.
   */
  @Remote("getUpdateForEditor")
  async getUpdateForEditor(updateId: string): Promise<ProjectUpdateEditorDto> {
    return translate(() => this.service.getUpdateForEditor({ actor: this.resolveCaller(this.ctx.invocation) }, updateId))
  }

  /**
   * Publish one progress update.
   * @param request - request id, project, health and optional body.
   * @returns the created update.
   */
  @Remote("createUpdate")
  async createUpdate(request: CreateProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return translate(() => this.service.createUpdate({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Edit an update's health and/or body.
   * @param request - update id, base revisions and edits.
   * @returns the updated update.
   */
  @Remote("updateUpdate")
  async updateUpdate(request: UpdateProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return translate(() => this.service.updateUpdate({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Soft-delete one progress update.
   * @param request - update id and baseRev.
   * @returns the deleted update.
   */
  @Remote("deleteUpdate")
  async deleteUpdate(request: DeleteProjectUpdateRequest): Promise<ProjectUpdateDto> {
    return translate(() => this.service.deleteUpdate({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Replace the project roster.
   * @param request - project id, revision and complete member set.
   * @returns the updated project.
   */
  @Remote("setMembers")
  async setMembers(request: SetProjectMembersRequest): Promise<ProjectDto> {
    return translate(() => this.service.setMembers({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Archive a project; workflow status is preserved.
   * @param request - project id and revision.
   * @returns the archived project.
   */
  @Remote("archive")
  async archive(request: ArchiveProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.archive({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Restore an archived project.
   * @param request - project id, revision and optional status for legacy rows.
   * @returns the restored project.
   */
  @Remote("unarchive")
  async unarchive(request: UnarchiveProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.unarchive({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Move a project to the trash.
   * @param request - project id and revision.
   * @returns the trashed project.
   */
  @Remote("trash")
  async trash(request: ProjectTrashRequest): Promise<ProjectDto> {
    return translate(() => this.service.trash({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Restore a trashed project.
   * @param request - project id and revision.
   * @returns the restored project.
   */
  @Remote("restore")
  async restore(request: ProjectTrashRequest): Promise<ProjectDto> {
    return translate(() => this.service.restore({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Permanently purge one trashed project.
   * @param request - project id and revision.
   * @returns the purged project row as it stood before removal.
   */
  @Remote("purge")
  async purge(request: ProjectTrashRequest): Promise<ProjectDto> {
    return translate(() => this.service.purge({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Read one project's local activity page.
   * @param request - project, page size and cursor.
   * @returns newest-first page.
   */
  @Remote("listActivity")
  async listActivity(request: GetProjectActivityRequest): Promise<ProjectActivityPageDto> {
    return translate(() => this.service.listActivity({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * List one project's external resource links.
   * @param projectId - owning project.
   * @returns resource links.
   */
  @Remote("listLinks")
  async listLinks(projectId: string): Promise<readonly ProjectExternalLinkDto[]> {
    return translate(() => this.service.listLinks({ actor: this.resolveCaller(this.ctx.invocation) }, projectId))
  }

  /**
   * Add one manual resource link to a project.
   * @param request - project id, URL and optional label.
   * @returns the created link.
   */
  @Remote("addLink")
  async addLink(request: AddProjectLinkRequest): Promise<ProjectExternalLinkDto> {
    return translate(() => this.service.addLink({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * List one scope's saved views.
   * @param request - scope kind and scope id.
   * @returns live views.
   */
  @Remote("listViews")
  async listViews(request: ListSavedViewsRequest): Promise<readonly SavedViewDto[]> {
    return translate(() => this.service.listViews({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Create one saved view in a scope.
   * @param request - request id, scope, name and config.
   * @returns the created view.
   */
  @Remote("createView")
  async createView(request: CreateSavedViewRequest): Promise<SavedViewDto> {
    return translate(() => this.service.createView({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update one saved view.
   * @param request - view id, revision and patch.
   * @returns the updated view.
   */
  @Remote("updateView")
  async updateView(request: UpdateSavedViewRequest): Promise<SavedViewDto> {
    return translate(() => this.service.updateView({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Soft-delete one saved view.
   * @param request - view id and revision.
   * @returns the deleted view.
   */
  @Remote("deleteView")
  async deleteView(request: DeleteSavedViewRequest): Promise<SavedViewDto> {
    return translate(() => this.service.deleteView({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Reorder live saved views in one scope.
   * @param request - scope and complete id order.
   * @returns views in the new order.
   */
  @Remote("reorderViews")
  async reorderViews(request: ReorderSavedViewsRequest): Promise<readonly SavedViewDto[]> {
    return translate(() => this.service.reorderViews({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw remoteErrorOf(error)
  }
}

/**
 * Map a domain failure onto one Remote code.
 * @param error - thrown value.
 * @returns the Remote failure.
 */
function remoteErrorOf(error: unknown): unknown {
  if (error instanceof MatterRemoteError) {
    return new RemoteError(error.code as never, error.message, (error.details ?? {}) as never)
  }
  const failure = projectFailureOf(error)
  if (failure === undefined) return error
  return new RemoteError(failure.code as never, failure.message, failure.details as never)
}
