/**
 * Project orchestration used by the Remote surface.
 *
 * The service owns no storage and no rules: it calls the project domain inside
 * the caller's database and lets domain failures travel unchanged. Progress and
 * roster are joined onto the DTO here so every caller sees the same derived
 * read model. Every method takes the acting principal explicitly, so the same
 * logic is testable without a Cordis context and no per-call state lives on the
 * instance.
 *
 * @module @matter/project-controller/service
 */

import { parseBlockArray } from "@matter/blocks"
import {
  archiveProject,
  createProject,
  createProjectMilestone,
  createProjectUpdate,
  deleteProjectMilestone,
  deleteProjectUpdate,
  getLatestProjectUpdate,
  getProject,
  getProjectMilestone,
  getProjectMilestoneProgress,
  getProjectProgress,
  getProjectUpdate,
  healthStale,
  isArchived,
  listProjectMembers,
  listProjectMilestones,
  listProjectUpdates,
  listProjects,
  milestoneState,
  purgeProject,
  reorderProjectMilestones,
  restoreProject,
  setProjectMembers,
  summarizeUpdateDiff,
  trashProject,
  unarchiveProject,
  updateProject,
  updateProjectMilestone,
  updateProjectMilestoneContent,
  updateProjectUpdate,
} from "@matter/project"
import {
  createSavedView,
  deleteSavedView,
  listSavedViews,
  reorderSavedViews,
  updateSavedView,
} from "@matter/saved-view"
import type { AsyncBackend } from "@matter/matter-http-client"
import { teamScopeVisible } from "@matter/team"
import {
  StorageError,
  type ActorContext,
  type MatterDb,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type ProjectUpdateRecord,
  type SavedViewRecord,
} from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  toProjectActivityDto,
  toProjectDto,
  toProjectMilestoneDto,
  toProjectUpdateDto,
  toSavedViewDto,
  type ArchiveProjectRequest,
  type AddProjectLinkRequest,
  type ProjectExternalLinkDto,
  type CreateProjectRequest,
  type CreateSavedViewRequest,
  type DeleteSavedViewRequest,
  type GetProjectActivityRequest,
  type ListSavedViewsRequest,
  type ProjectActivityPageDto,
  type ProjectDto,
  type ProjectMilestoneDto,
  type ProjectMilestoneEditorDto,
  type CreateMilestoneRequest,
  type CreateProjectUpdateRequest,
  type DeleteMilestoneRequest,
  type DeleteProjectUpdateRequest,
  type ProjectTrashRequest,
  type ProjectUpdateDto,
  type ProjectUpdateEditorDto,
  type ReorderSavedViewsRequest,
  type ReorderMilestonesRequest,
  type SavedViewDto,
  type SetProjectMembersRequest,
  type UpdateMilestoneContentRequest,
  type UpdateMilestoneRequest,
  type UpdateSavedViewRequest,
  type UnarchiveProjectRequest,
  type UpdateProjectRequest,
  type UpdateProjectUpdateRequest,
} from "./dto.ts"

/** The acting principal for one call, resolved from the transport. */
export interface ProjectCaller {
  /** Actor context; never taken from client input. */
  readonly actor: ActorContext
  /** Workspace role, for team visibility scope; absent falls back by actor kind. */
  readonly role?: MemberRole
}

/** Project orchestration over one database handle. */
/** Backend port the Remote surface depends on; implemented by the local service and the HTTP adapter. */
export type ProjectBackend = AsyncBackend<Pick<ProjectService, keyof ProjectService>>

export class ProjectService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
  ) {}

  private teamVisible(caller: ProjectCaller, record: ProjectRecord): boolean {
    if (record.teamId === undefined) return true
    const role = caller.role ?? (caller.actor.kind === "owner" ? "owner" : "member")
    return teamScopeVisible(this.db, {
      workspaceId: record.workspaceId,
      userId: caller.actor.actorId,
      role,
    }, record.teamId)
  }

  private visibleProject(caller: ProjectCaller, record: ProjectRecord): ProjectRecord {
    if (!this.teamVisible(caller, record)) throw new StorageError("storage/not-found", `no project ${record.id}`)
    return record
  }

  /**
   * List the caller's workspace projects.
   * @param caller - acting principal.
   * @param options - archived projects are hidden unless `includeArchived` is true.
   * @returns projects in creation order with roster and derived progress.
   */
  list(caller: ProjectCaller, options: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean } = {}): readonly ProjectDto[] {
    return listProjects(this.db, caller.actor.workspaceId, options)
      .filter(record => this.teamVisible(caller, record))
      .map(record => this.dto(caller, record))
  }

  /**
   * Read one project.
   * @param caller - acting principal.
   * @param projectId - project id.
   * @returns the project.
   */
  get(caller: ProjectCaller, projectId: string): ProjectDto {
    return this.dto(caller, this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, projectId)))
  }

  /**
   * Create a project and its overview document.
   * @param caller - acting principal.
   * @param input - title, request id and optional fields.
   * @returns the created project.
   */
  create(caller: ProjectCaller, input: CreateProjectRequest): ProjectDto {
    const result = createProject(this.db, caller.actor, {
      requestId: input.requestId,
      title: input.title,
      ...(input.key === undefined ? {} : { key: input.key }),
      ...(input.status === undefined ? {} : { status: input.status as never }),
      ...(input.priority === undefined ? {} : { priority: input.priority as never }),
      ...(input.leadId === undefined ? {} : { leadId: input.leadId }),
      ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
      ...(input.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.dshWorkspaceId }),
      ...(input.labels === undefined ? {} : { labels: input.labels }),
      ...(input.startDate === undefined ? {} : { startDate: input.startDate }),
      ...(input.startResolution === undefined ? {} : { startResolution: input.startResolution as never }),
      ...(input.targetDate === undefined ? {} : { targetDate: input.targetDate }),
      ...(input.targetResolution === undefined ? {} : { targetResolution: input.targetResolution as never }),
      ...(input.members === undefined ? {} : { members: input.members }),
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.icon === undefined ? {} : { icon: input.icon }),
      ...(input.color === undefined ? {} : { color: input.color }),
      ...(input.updateCadence === undefined ? {} : { updateCadence: input.updateCadence as never }),
    }, this.options())
    return this.dto(caller, result.project)
  }

  /**
   * Update project metadata.
   * @param caller - acting principal.
   * @param input - project id, revision and patch.
   * @returns the updated project.
   */
  update(caller: ProjectCaller, input: UpdateProjectRequest): ProjectDto {
    const record = updateProject(this.db, caller.actor, {
      projectId: input.projectId,
      baseRev: input.baseRev,
      patch: {
        ...(input.patch.title === undefined ? {} : { title: input.patch.title }),
        ...(input.patch.status === undefined ? {} : { status: input.patch.status as never }),
        ...(input.patch.priority === undefined ? {} : { priority: input.patch.priority as never }),
        ...(input.patch.leadId === undefined ? {} : { leadId: input.patch.leadId }),
        ...(input.patch.teamId === undefined ? {} : { teamId: input.patch.teamId }),
        ...(input.patch.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.patch.dshWorkspaceId }),
        ...(input.patch.labels === undefined ? {} : { labels: input.patch.labels }),
        ...(input.patch.summary === undefined ? {} : { summary: input.patch.summary }),
        ...(input.patch.icon === undefined ? {} : { icon: input.patch.icon }),
        ...(input.patch.color === undefined ? {} : { color: input.patch.color }),
        ...(input.patch.updateCadence === undefined ? {} : { updateCadence: input.patch.updateCadence as never }),
        ...(input.patch.startDate === undefined ? {} : { startDate: input.patch.startDate }),
        ...(input.patch.startResolution === undefined ? {} : { startResolution: input.patch.startResolution as never }),
        ...(input.patch.targetDate === undefined ? {} : { targetDate: input.patch.targetDate }),
        ...(input.patch.targetResolution === undefined ? {} : { targetResolution: input.patch.targetResolution as never }),
      },
    }, this.options())
    return this.dto(caller, record)
  }

  /**
   * Replace the roster under the project revision check.
   * @param caller - acting principal.
   * @param input - project id, revision and next members.
   * @returns the updated project.
   */
  setMembers(caller: ProjectCaller, input: SetProjectMembersRequest): ProjectDto {
    const record = setProjectMembers(this.db, caller.actor, {
      projectId: input.projectId,
      baseRev: input.baseRev,
      memberIds: input.memberIds,
    }, this.options())
    return this.dto(caller, record)
  }

  /**
   * Archive a project; workflow status is preserved.
   * @param caller - acting principal.
   * @param input - project id and revision.
   * @returns the archived project.
   */
  archive(caller: ProjectCaller, input: ArchiveProjectRequest): ProjectDto {
    return this.dto(caller, archiveProject(this.db, caller.actor, input, this.options()))
  }

  /**
   * Restore an archived project.
   * @param caller - acting principal.
   * @param input - project id, revision and optional legacy status choice.
   * @returns the restored project.
   */
  unarchive(caller: ProjectCaller, input: UnarchiveProjectRequest): ProjectDto {
    const record = unarchiveProject(this.db, caller.actor, {
      projectId: input.projectId,
      baseRev: input.baseRev,
      ...(input.status === undefined ? {} : { status: input.status as never }),
    }, this.options())
    return this.dto(caller, record)
  }

  /**
   * Move a project to the trash; archive and workflow status are preserved.
   * @param caller - acting principal.
   * @param input - project id and revision.
   * @returns the trashed project.
   */
  trash(caller: ProjectCaller, input: ProjectTrashRequest): ProjectDto {
    return this.dto(caller, trashProject(this.db, caller.actor, input, this.options()))
  }

  /**
   * Restore a trashed project.
   * @param caller - acting principal.
   * @param input - project id and revision.
   * @returns the restored project.
   */
  restore(caller: ProjectCaller, input: ProjectTrashRequest): ProjectDto {
    return this.dto(caller, restoreProject(this.db, caller.actor, input, this.options()))
  }

  /**
   * Permanently purge one trashed project with no remaining live children.
   * @param caller - acting principal.
   * @param input - project id and revision.
   * @returns the purged project as it stood before removal.
   */
  purge(caller: ProjectCaller, input: ProjectTrashRequest): ProjectDto {
    this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, input.projectId))
    const record = purgeProject(this.db, caller.actor, input, this.options())
    return toProjectDto(record, { memberIds: [], progress: getProjectProgress(this.db, caller.actor.workspaceId, record.id) })
  }

  /**
   * Read one project's local activity newest first.
   * @param caller - acting principal.
   * @param request - project, page size and exclusive sequence cursor.
   * @returns newest-first activity page plus the next older cursor.
   */
  listActivity(caller: ProjectCaller, request: GetProjectActivityRequest): ProjectActivityPageDto {
    this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, request.projectId))
    const limit = Math.min(100, Math.max(1, Math.floor(request.limit ?? 20)))
    const rows = this.db.read((tx) => {
      const projectRows = tx.activity.list("project", request.projectId, 1000)
      const milestones = tx.projectMilestones.list(caller.actor.workspaceId, request.projectId, { includeDeleted: true })
      const updates = tx.projectUpdates.list(caller.actor.workspaceId, request.projectId, { includeDeleted: true })
      const childRows = [
        ...milestones.flatMap(entry => tx.activity.list("project-milestone", entry.id, 1000)),
        ...updates.flatMap(entry => tx.activity.list("project-update", entry.id, 1000)),
      ]
      return [...projectRows, ...childRows].sort((a, b) => a.seq - b.seq)
    })
      .filter(row => request.beforeSeq === undefined || row.seq < request.beforeSeq)
    const pageRows = rows.slice(Math.max(0, rows.length - limit))
    const oldest = pageRows[0]
    const hasOlder = rows.length > pageRows.length
    return {
      items: [...pageRows].reverse().map(toProjectActivityDto),
      ...(hasOlder && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
    }
  }

  /**
   * List one project's external resource links in creation order.
   * @param caller - acting principal.
   * @param projectId - owning project.
   * @returns resource links.
   */
  listLinks(caller: ProjectCaller, projectId: string): readonly ProjectExternalLinkDto[] {
    this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, projectId))
    return this.db.read(tx => tx.externalLinks.listForEntity(caller.actor.workspaceId, "project", projectId)).map(link => ({
      id: link.id,
      provider: link.provider,
      kind: link.kind,
      externalId: link.externalId,
      ...(link.url === undefined ? {} : { url: link.url }),
      ...(typeof (link.state as Record<string, unknown> | undefined)?.["label"] === "string"
        ? { label: String((link.state as Record<string, unknown>)["label"]) }
        : {}),
    }))
  }

  /**
   * Add one manual resource link to a project; external links never grant
   * visibility to the remote resource.
   * @param caller - acting principal.
   * @param request - project id, URL and optional label.
   * @returns the created link.
   */
  addLink(caller: ProjectCaller, request: AddProjectLinkRequest): ProjectExternalLinkDto {
    const project = this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, request.projectId))
    if (project.deletedAt !== undefined) {
      throw new StorageError("storage/invalid-request", `project ${project.id} is trashed; links are read-only`, {
        cause: { reason: "project/trashed", projectId: project.id },
      })
    }
    if (isArchived(project)) throw new StorageError("storage/invalid-request", `project ${project.id} is archived; links are read-only`)
    const url = request.url.trim()
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new StorageError("storage/invalid-request", "project link URL must be an http(s) URL")
    const label = request.label?.trim()
    const now = (this.now ?? Date.now)()
    return this.db.transaction(tx => {
      const sequence = tx.sequences.next("external-link")
      const id = `LNK-${String(sequence)}`
      tx.externalLinks.insert({
        id,
        workspaceId: caller.actor.workspaceId,
        entityKind: "project",
        entityId: project.id,
        provider: "manual",
        kind: "link",
        externalId: url,
        url,
        ...(label === undefined || label === "" ? {} : { state: { label } }),
        syncedAt: now,
        createdAt: now,
      })
      tx.activity.append({
        entityKind: "project",
        entityId: project.id,
        event: "project/changed",
        actorId: caller.actor.actorId,
        at: now,
        uid: `${id}:${request.requestId ?? String(now)}`,
        payload: { fields: { links: { added: url } } },
      })
      tx.outbox.append({
        type: "project/changed",
        entityKind: "project",
        entityId: project.id,
        rev: project.rev,
        actorId: caller.actor.actorId,
        at: now,
        payload: { fields: { links: { added: url } } },
      })
      return {
        id,
        provider: "manual",
        kind: "link",
        externalId: url,
        url,
        ...(label === undefined || label === "" ? {} : { label }),
      }
    })
  }

  /**
   * List one scope's live saved views in manual order.
   * @param caller - acting principal.
   * @param request - scope kind and scope id.
   * @returns live view DTOs.
   */
  listViews(caller: ProjectCaller, request: ListSavedViewsRequest): readonly SavedViewDto[] {
    this.assertScopeVisible(caller, request.scopeKind, request.scopeId)
    return listSavedViews(this.db, caller.actor.workspaceId, request.scopeKind, request.scopeId).map(toSavedViewDto)
  }

  /**
   * Create one saved view inside a project scope.
   * @param caller - acting principal.
   * @param request - request id, scope, name and config.
   * @returns the created view.
   */
  createView(caller: ProjectCaller, request: CreateSavedViewRequest): SavedViewDto {
    this.assertScopeVisible(caller, request.scopeKind, request.scopeId)
    return toSavedViewDto(createSavedView(this.db, caller.actor, {
      requestId: request.requestId,
      scopeKind: request.scopeKind as never,
      scopeId: request.scopeId,
      name: request.name,
      config: request.config,
      ...(request.sortKey === undefined ? {} : { sortKey: request.sortKey }),
    }, this.options()))
  }

  /**
   * Update one saved view's name, config or order key under baseRev.
   * @param caller - acting principal.
   * @param request - view id, revision and patch.
   * @returns the updated view.
   */
  updateView(caller: ProjectCaller, request: UpdateSavedViewRequest): SavedViewDto {
    const current = this.visibleView(caller, request.viewId)
    return toSavedViewDto(updateSavedView(this.db, caller.actor, {
      viewId: current.id,
      baseRev: request.baseRev,
      patch: {
        ...(request.patch.name === undefined ? {} : { name: request.patch.name }),
        ...(request.patch.config === undefined ? {} : { config: request.patch.config }),
        ...(request.patch.sortKey === undefined ? {} : { sortKey: request.patch.sortKey }),
      },
    }, this.options()))
  }

  /**
   * Soft-delete one saved view.
   * @param caller - acting principal.
   * @param request - view id and revision.
   * @returns the deleted view.
   */
  deleteView(caller: ProjectCaller, request: DeleteSavedViewRequest): SavedViewDto {
    const current = this.visibleView(caller, request.viewId)
    return toSavedViewDto(deleteSavedView(this.db, caller.actor, {
      viewId: current.id,
      baseRev: request.baseRev,
    }, this.options()))
  }

  /**
   * Reorder every live saved view in one scope.
   * @param caller - acting principal.
   * @param request - scope and complete id order.
   * @returns views in the new order.
   */
  reorderViews(caller: ProjectCaller, request: ReorderSavedViewsRequest): readonly SavedViewDto[] {
    this.assertScopeVisible(caller, request.scopeKind, request.scopeId)
    return reorderSavedViews(this.db, caller.actor, {
      scopeKind: request.scopeKind as never,
      scopeId: request.scopeId,
      ids: request.ids,
    }, this.options()).map(toSavedViewDto)
  }

  /**
   * List live milestones of one project in manual order.
   * @param caller - acting principal.
   * @param projectId - owning project.
   * @returns milestones with derived progress and state.
   */
  listMilestones(caller: ProjectCaller, projectId: string): readonly ProjectMilestoneDto[] {
    this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, projectId))
    return this.milestoneDtos(listProjectMilestones(this.db, caller.actor.workspaceId, projectId))
  }

  /**
   * Create one project milestone.
   * @param caller - acting principal.
   * @param request - request id, project, title and optional plan/body.
   * @returns the created milestone.
   */
  createMilestone(caller: ProjectCaller, request: CreateMilestoneRequest): ProjectMilestoneDto {
    return this.milestoneDto(createProjectMilestone(this.db, caller.actor, {
      requestId: request.requestId,
      projectId: request.projectId,
      title: request.title,
      ...(request.targetDate === undefined ? {} : { targetDate: request.targetDate }),
      ...(request.sortKey === undefined ? {} : { sortKey: request.sortKey }),
      ...(request.md === undefined ? {} : { md: request.md }),
      ...(request.blocksJson === undefined ? {} : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }),
    }, this.options()))
  }

  /**
   * Read one milestone's editable description.
   * @param caller - acting principal.
   * @param milestoneId - milestone id.
   * @returns Markdown, serialized blocks and content revision.
   */
  getMilestoneForEditor(caller: ProjectCaller, milestoneId: string): ProjectMilestoneEditorDto {
    const record = getProjectMilestone(this.db, caller.actor.workspaceId, milestoneId)
    return {
      id: record.id,
      md: record.md ?? "",
      blocksJson: JSON.stringify(record.blocks ?? []),
      contentRev: record.contentRev,
    }
  }

  /**
   * Update milestone title or target date under `baseRev`.
   * @param caller - acting principal.
   * @param request - milestone id, baseRev and patch.
   * @returns the updated milestone.
   */
  updateMilestone(caller: ProjectCaller, request: UpdateMilestoneRequest): ProjectMilestoneDto {
    return this.milestoneDto(updateProjectMilestone(this.db, caller.actor, {
      milestoneId: request.milestoneId,
      baseRev: request.baseRev,
      patch: {
        ...(request.patch.title === undefined ? {} : { title: request.patch.title }),
        ...(request.patch.targetDate === undefined ? {} : { targetDate: request.patch.targetDate }),
      },
    }, this.options()))
  }

  /**
   * Replace milestone description under `baseContentRev`.
   * @param caller - acting principal.
   * @param request - milestone id, baseContentRev and exactly one body channel.
   * @returns the updated milestone.
   */
  updateMilestoneContent(caller: ProjectCaller, request: UpdateMilestoneContentRequest): ProjectMilestoneDto {
    if ((request.md === undefined) === (request.blocksJson === undefined)) {
      throw new StorageError("storage/invalid-request", "milestone content needs exactly one of md or blocksJson")
    }
    const channel = request.blocksJson === undefined
      ? { md: request.md ?? "" }
      : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }
    return this.milestoneDto(updateProjectMilestoneContent(this.db, caller.actor, {
      milestoneId: request.milestoneId,
      baseContentRev: request.baseContentRev,
      channel,
    }, this.options()))
  }

  /**
   * Delete a milestone and clear linked work items.
   * @param caller - acting principal.
   * @param request - milestone id and baseRev.
   * @returns the deleted milestone row.
   */
  deleteMilestone(caller: ProjectCaller, request: DeleteMilestoneRequest): ProjectMilestoneDto {
    return this.milestoneDto(deleteProjectMilestone(this.db, caller.actor, request, this.options()))
  }

  /**
   * Reorder every live milestone in one project.
   * @param caller - acting principal.
   * @param request - project id and complete id order.
   * @returns milestones in the new order.
   */
  reorderMilestones(caller: ProjectCaller, request: ReorderMilestonesRequest): readonly ProjectMilestoneDto[] {
    const records = reorderProjectMilestones(this.db, caller.actor, request, this.options())
    return this.milestoneDtos(records)
  }

  /**
   * List live progress updates of one project, newest first.
   * @param caller - acting principal.
   * @param projectId - owning project.
   * @returns update DTOs with frozen snapshots and derived diffs.
   */
  listUpdates(caller: ProjectCaller, projectId: string): readonly ProjectUpdateDto[] {
    const records = listProjectUpdates(this.db, caller.actor.workspaceId, projectId)
    return this.updateDtos(records)
  }

  /**
   * Read one update's editable body.
   * @param caller - acting principal.
   * @param updateId - update id.
   * @returns Markdown, serialized blocks and content revision.
   */
  getUpdateForEditor(caller: ProjectCaller, updateId: string): ProjectUpdateEditorDto {
    const record = getProjectUpdate(this.db, caller.actor.workspaceId, updateId)
    return {
      id: record.id,
      md: record.md ?? "",
      blocksJson: JSON.stringify(record.blocks ?? []),
      contentRev: record.contentRev,
    }
  }

  /**
   * Publish one progress update, freezing current progress in its transaction.
   * @param caller - author principal.
   * @param request - request id, project, health and optional body.
   * @returns the created update.
   */
  createUpdate(caller: ProjectCaller, request: CreateProjectUpdateRequest): ProjectUpdateDto {
    const record = createProjectUpdate(this.db, caller.actor, {
      requestId: request.requestId,
      projectId: request.projectId,
      health: request.health as never,
      ...(request.md === undefined ? {} : { md: request.md }),
      ...(request.blocksJson === undefined ? {} : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }),
    }, this.options())
    return this.updateDto(record)
  }

  /**
   * Edit an update's health and/or body; its frozen snapshot stays unchanged.
   * @param caller - author or owner principal.
   * @param request - update id, base revisions and optional edits.
   * @returns the updated update.
   */
  updateUpdate(caller: ProjectCaller, request: UpdateProjectUpdateRequest): ProjectUpdateDto {
    if (request.md !== undefined && request.blocksJson !== undefined) {
      throw new StorageError("storage/invalid-request", "project update edit accepts either md or blocksJson, not both")
    }
    return this.updateDto(updateProjectUpdate(this.db, caller.actor, {
      updateId: request.updateId,
      baseRev: request.baseRev,
      ...(request.health === undefined ? {} : { health: request.health as never }),
      ...(request.baseContentRev === undefined ? {} : { baseContentRev: request.baseContentRev }),
      ...(request.md === undefined ? {} : { md: request.md }),
      ...(request.blocksJson === undefined ? {} : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }),
    }, this.options()))
  }

  /**
   * Soft-delete one progress update.
   * @param caller - author or owner principal.
   * @param request - update id and baseRev.
   * @returns the deleted update.
   */
  deleteUpdate(caller: ProjectCaller, request: DeleteProjectUpdateRequest): ProjectUpdateDto {
    return toProjectUpdateDto(deleteProjectUpdate(this.db, caller.actor, request, this.options()))
  }

  /**
   * Build derived milestone views, marking the first open milestone as `next`.
   * @param records - stored milestones in manual order.
   * @returns wire DTOs.
   */
  private milestoneDtos(records: readonly ProjectMilestoneRecord[]): readonly ProjectMilestoneDto[] {
    const today = new Date((this.now ?? Date.now)()).toISOString().slice(0, 10)
    const readings = records.map((record) => {
      const progress = getProjectMilestoneProgress(this.db, record.workspaceId, record)
      return { record, progress, base: milestoneState(record, progress, today) }
    })
    const focus = readings.find(reading => reading.base === "open")
    return readings.map(({ record, progress, base }) => toProjectMilestoneDto(
      record,
      progress,
      base === "open" && record.id === focus?.record.id ? "next" : base,
    ))
  }

  /**
   * Build one derived milestone view, computing the project's current focus.
   * @param record - stored milestone.
   * @returns wire DTO.
   */
  private milestoneDto(record: ProjectMilestoneRecord): ProjectMilestoneDto {
    const siblings = listProjectMilestones(this.db, record.workspaceId, record.projectId)
    const dto = this.milestoneDtos(siblings).find(entry => entry.id === record.id)
    if (dto !== undefined) return dto
    const progress = getProjectMilestoneProgress(this.db, record.workspaceId, record)
    const today = new Date((this.now ?? Date.now)()).toISOString().slice(0, 10)
    return toProjectMilestoneDto(record, progress, milestoneState(record, progress, today))
  }

  /**
   * Build update DTOs newest first with a derived diff against the next older
   * live snapshot.
   * @param records - stored updates newest first.
   * @returns wire DTOs.
   */
  private updateDtos(records: readonly ProjectUpdateRecord[]): readonly ProjectUpdateDto[] {
    return records.map((record, index) => {
      const older = records[index + 1]
      const diff = older === undefined
        ? undefined
        : summarizeUpdateDiff(older.snapshot as never, record.snapshot as never)
      return toProjectUpdateDto(record, diff)
    })
  }

  /**
   * Build one update DTO with a derived diff against its next older live row.
   * @param record - stored update.
   * @returns wire DTO.
   */
  private updateDto(record: ProjectUpdateRecord): ProjectUpdateDto {
    const live = listProjectUpdates(this.db, record.workspaceId, record.projectId)
    const dto = this.updateDtos(live).find(entry => entry.id === record.id)
    return dto ?? toProjectUpdateDto(record)
  }

  /**
   * Refuse a saved-view scope the caller's team visibility cannot see.
   * @param caller - acting principal.
   * @param scopeKind - project or workspace.
   * @param scopeId - owning project or workspace id.
   */
  private assertScopeVisible(caller: ProjectCaller, scopeKind: string, scopeId: string): void {
    if (scopeKind === "workspace") throw new StorageError("storage/invalid-request", "workspace-scoped saved views are not enabled yet")
    if (scopeKind !== "project") throw new StorageError("storage/invalid-request", `unknown saved-view scope ${scopeKind}`)
    this.visibleProject(caller, getProject(this.db, caller.actor.workspaceId, scopeId))
  }

  /**
   * Load one view and apply its project scope's visibility.
   * @param caller - acting principal.
   * @param viewId - saved view id.
   * @returns stored view.
   */
  private visibleView(caller: ProjectCaller, viewId: string): SavedViewRecord {
    const view = this.db.read(tx => tx.savedViews.get(viewId))
    if (view === undefined || view.workspaceId !== caller.actor.workspaceId) {
      throw new StorageError("storage/not-found", `no saved view ${viewId}`, { cause: { viewId } })
    }
    this.assertScopeVisible(caller, view.scopeKind, view.scopeId)
    return view
  }

  /**
   * Build the derived view of one stored project for this caller's workspace.
   * @param caller - acting principal.
   * @param record - stored project row.
   * @returns wire DTO with roster and progress.
   */
  private dto(caller: ProjectCaller, record: ProjectRecord): ProjectDto {
    const memberIds = listProjectMembers(this.db, caller.actor.workspaceId, record.id)
    const progress = getProjectProgress(this.db, caller.actor.workspaceId, record.id)
    const latest = getLatestProjectUpdate(this.db, caller.actor.workspaceId, record.id)
    const now = (this.now ?? Date.now)()
    return toProjectDto(record, {
      memberIds,
      progress,
      ...(latest === undefined ? {} : { health: latest.health, healthUpdatedAt: latest.createdAt }),
      ...(healthStale(latest?.createdAt, record.updateCadence, now) ? { healthStale: true } : {}),
    })
  }

  /**
   * Build domain options.
   * @returns options with the configured clock.
   */
  private options(): { readonly now?: () => number } {
    return this.now === undefined ? {} : { now: this.now }
  }
}
