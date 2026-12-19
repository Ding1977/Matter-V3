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
  ArchiveProjectRequest,
  CreateMilestoneRequest,
  CreateProjectRequest,
  CreateProjectUpdateRequest,
  DeleteMilestoneRequest,
  DeleteProjectUpdateRequest,
  ProjectDto,
  ProjectMilestoneDto,
  ProjectMilestoneEditorDto,
  ProjectUpdateDto,
  ProjectUpdateEditorDto,
  ReorderMilestonesRequest,
  SetProjectMembersRequest,
  UnarchiveProjectRequest,
  UpdateMilestoneContentRequest,
  UpdateMilestoneRequest,
  UpdateProjectRequest,
  UpdateProjectUpdateRequest,
} from "./dto.ts"
import type { ProjectService } from "./service.ts"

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
    private readonly service: ProjectService,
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
  async list(options: { readonly includeArchived?: boolean }): Promise<readonly ProjectDto[]> {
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
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
function translate<T>(run: () => T): T {
  try {
    return run()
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
  if (error instanceof StorageError) {
    if (error.code === "storage/conflict") {
      const cause = error.cause
      const detail = cause !== null && typeof cause === "object" ? cause : {}
      const id = String(Reflect.get(detail, "id") ?? "")
      // Body conflicts carry the current content revision rather than the metadata rev.
      const rev = Number(Reflect.get(detail, "rev") ?? Reflect.get(detail, "contentRev") ?? 0)
      if (id.startsWith("MIL-")) return new RemoteError("project-milestone/conflict", error.message, { milestoneId: id, rev })
      if (id.startsWith("PUP-")) return new RemoteError("project-update/conflict", error.message, { updateId: id, rev })
      return new RemoteError("project/conflict", error.message, { projectId: id, rev })
    }
    if (error.code === "storage/not-found") {
      const cause = error.cause
      const detail = cause !== null && typeof cause === "object" ? cause : {}
      const milestoneId = Reflect.get(detail, "milestoneId")
      if (typeof milestoneId === "string") return new RemoteError("project-milestone/not-found", error.message, { milestoneId })
      const updateId = Reflect.get(detail, "updateId")
      if (typeof updateId === "string") return new RemoteError("project-update/not-found", error.message, { updateId })
      return new RemoteError("project/not-found", error.message, { projectId: "" })
    }
    return new RemoteError("gateway/bad-request", error.message, {})
  }
  return error
}
