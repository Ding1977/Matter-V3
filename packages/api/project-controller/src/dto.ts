/**
 * Wire shapes for projects.
 *
 * The Remote contract carries JSON-safe scalars only: the domain's `props`
 * escape hatch and overview blocks never cross it. Progress is derived from
 * work items by the domain; the client renders it, never recomputes it.
 *
 * @module @matter/project-controller/dto
 */

import type { ProjectUpdateDiff, ProjectUpdateSnapshot } from "@matter/project"
import type { SavedViewConfig } from "@matter/saved-view"
import type { ProjectMilestoneRecord, ProjectRecord, ProjectUpdateRecord } from "@matter/storage"

/** Derived progress summary as the client receives it. */
export interface ProjectProgressDto {
  /** All live work items assigned to the project. */
  readonly total: number
  /** Denominator: assigned items except canceled/duplicate. */
  readonly scope: number
  /** Done items. */
  readonly completed: number
  /** in_progress or in_review items. */
  readonly started: number
  /** backlog or todo items. */
  readonly unstarted: number
  /** canceled plus duplicate items. */
  readonly excluded: number
  /** Canceled items. */
  readonly canceled: number
  /** Duplicate items. */
  readonly duplicate: number
  /** completed / scope, or null when there is no work to measure. */
  readonly progress: number | null
}

/** Server-side enrichment supplied to the projection alongside the stored row. */
export interface ProjectDtoReadModel {
  /** Roster member ids in addition order. */
  readonly memberIds: readonly string[]
  /** Derived progress. */
  readonly progress: ProjectProgressDto
  /** Latest reported health, absent when no live update exists. */
  readonly health?: string
  /** Instant of the latest health report, when any. */
  readonly healthUpdatedAt?: number
  /** True when the project's cadence says a fresh health report is due. */
  readonly healthStale?: boolean
}

/** One project activity item as the project detail page receives it. */
export interface ProjectActivityItemDto {
  /** Stable per-source item id. */
  readonly id: string
  /** Owning source, always `matter` for local project activity. */
  readonly source: string
  /** Normalized item kind. */
  readonly kind: string
  /** Source event name for `event` items. */
  readonly eventType: string
  /** Source-local sequence for stable ordering. */
  readonly seq: number
  /** Acting principal id as recorded by the source. */
  readonly actorId: string
  /** Resolved actor display name, when the actor is a workspace account. */
  readonly actorName?: string
  /** Activity instant in epoch milliseconds. */
  readonly at: number
  /** Serialized detail payload; JSON text keeps event fields across Typert. */
  readonly payloadJson?: string
}

/** Request for one project activity page. */
export interface GetProjectActivityRequest {
  /** Project id. */
  readonly projectId: string
  /** Maximum items in this page; defaults to 20, capped at 100. */
  readonly limit?: number
  /** Exclusive source sequence cursor for older items. */
  readonly beforeSeq?: number
}

/** One newest-first project activity page. */
export interface ProjectActivityPageDto {
  /** Items newest first. */
  readonly items: readonly ProjectActivityItemDto[]
  /** Cursor for the next older page; absent when no older item remains. */
  readonly nextBeforeSeq?: number
}

/** One project as the client receives it. */
export interface ProjectDto {
  /** Project id. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Short key. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Workflow status; legacy archived rows may still report `archived`. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Lead member id, when assigned. */
  readonly leadId?: string
  /** Team the project belongs to, when any. */
  readonly teamId?: string
  /** Linked DSH workspace, when any. */
  readonly dshWorkspaceId?: string
  /** Flat labels; older peers omit it and clients treat absence as empty. */
  readonly labels?: readonly string[]
  /** Short project summary. */
  readonly summary?: string
  /** Project icon key or emoji. */
  readonly icon?: string
  /** Project accent color key from the shared palette. */
  readonly color?: string
  /** Desired progress-update cadence. */
  readonly updateCadence?: string
  /** Planned start civil date. */
  readonly startDate?: string
  /** Planned start granularity. */
  readonly startResolution?: string
  /** Planned target civil date. */
  readonly targetDate?: string
  /** Planned target granularity. */
  readonly targetResolution?: string
  /** First active instant. */
  readonly startedAt?: number
  /** Completion instant. */
  readonly completedAt?: number
  /** Cancellation instant. */
  readonly canceledAt?: number
  /** Archive instant. */
  readonly archivedAt?: number
  /** Matter document carrying the project overview. */
  readonly overviewDocumentId?: string
  /** Roster member ids; older peers omit it. */
  readonly memberIds?: readonly string[]
  /** Derived work-item progress; older peers omit it. */
  readonly progress?: ProjectProgressDto
  /** Latest reported health, when a future update exists; absent means unknown. */
  readonly health?: string
  /** Instant of the latest health report, when any. */
  readonly healthUpdatedAt?: number
  /** True when the configured cadence says a fresh report is due. */
  readonly healthStale?: boolean
  /** Soft-delete instant, when trashed. */
  readonly deletedAt?: number
  /** Metadata revision. */
  readonly rev: number
  /** Creation instant in epoch milliseconds. */
  readonly createdAt: number
  /** Last write instant in epoch milliseconds. */
  readonly updatedAt: number
}

/**
 * Project a stored project onto the wire shape.
 * @param record - stored project.
 * @param model - roster and derived progress, defaulting to an empty workspace view.
 * @returns the wire value.
 */
export function toProjectDto(
  record: ProjectRecord,
  model: ProjectDtoReadModel = { memberIds: [], progress: emptyProgress() },
): ProjectDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    key: record.key,
    title: record.title,
    status: record.status,
    labels: [...record.labels],
    memberIds: [...model.memberIds],
    progress: model.progress,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.priority === undefined ? {} : { priority: record.priority }),
    ...(record.leadId === undefined ? {} : { leadId: record.leadId }),
    ...(record.teamId === undefined ? {} : { teamId: record.teamId }),
    ...(record.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: record.dshWorkspaceId }),
    ...(record.startDate === undefined ? {} : { startDate: record.startDate }),
    ...(record.startResolution === undefined ? {} : { startResolution: record.startResolution }),
    ...(record.targetDate === undefined ? {} : { targetDate: record.targetDate }),
    ...(record.targetResolution === undefined ? {} : { targetResolution: record.targetResolution }),
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    ...(record.completedAt === undefined ? {} : { completedAt: record.completedAt }),
    ...(record.canceledAt === undefined ? {} : { canceledAt: record.canceledAt }),
    ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
    ...(record.overviewDocumentId === undefined ? {} : { overviewDocumentId: record.overviewDocumentId }),
    ...(model.health === undefined ? {} : { health: model.health }),
    ...(model.healthUpdatedAt === undefined ? {} : { healthUpdatedAt: model.healthUpdatedAt }),
    ...(model.healthStale === true ? { healthStale: true } : {}),
    ...(record.summary === undefined ? {} : { summary: record.summary }),
    ...(record.icon === undefined ? {} : { icon: record.icon }),
    ...(record.color === undefined ? {} : { color: record.color }),
    ...(record.updateCadence === undefined ? {} : { updateCadence: record.updateCadence }),
    ...(record.deletedAt === undefined ? {} : { deletedAt: record.deletedAt }),
  }
}

/**
 * Zero-work progress used before the domain read model is joined in tests.
 * @returns progress with a null ratio, distinct from 0%.
 */
export function emptyProgress(): ProjectProgressDto {
  return {
    total: 0,
    scope: 0,
    completed: 0,
    started: 0,
    unstarted: 0,
    excluded: 0,
    canceled: 0,
    duplicate: 0,
    progress: null,
  }
}

/**
 * Project a stored milestone onto the wire shape.
 * @param record - stored milestone.
 * @param progress - derived linked-item progress.
 * @param state - derived done/overdue/open state.
 * @returns the wire value.
 */
export function toProjectMilestoneDto(
  record: ProjectMilestoneRecord,
  progress: ProjectProgressDto,
  state: "done" | "overdue" | "next" | "open",
): ProjectMilestoneDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    projectId: record.projectId,
    title: record.title,
    rev: record.rev,
    contentRev: record.contentRev,
    sortKey: record.sortKey,
    state,
    progress,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.md === undefined ? {} : { md: record.md }),
    ...(record.targetDate === undefined ? {} : { targetDate: record.targetDate }),
  }
}

/** Create request on the wire; extension `props` stay off the contract. */
export interface CreateProjectRequest {
  /** Client request id. */
  readonly requestId: string
  /** Display title. */
  readonly title: string
  /** Short key; derived when omitted. */
  readonly key?: string
  /** Initial workflow status; defaults to planned. */
  readonly status?: string
  /** Priority value from the shared vocabulary. */
  readonly priority?: string
  /** Lead member id. */
  readonly leadId?: string
  /** Team attribution, when any. */
  readonly teamId?: string
  /** Linked DSH workspace. */
  readonly dshWorkspaceId?: string
  /** Flat labels. */
  readonly labels?: readonly string[]
  /** Planned start civil date. */
  readonly startDate?: string
  /** Start granularity. */
  readonly startResolution?: string
  /** Planned target civil date. */
  readonly targetDate?: string
  /** Target granularity. */
  readonly targetResolution?: string
  /** Additional roster ids. */
  readonly members?: readonly string[]
  /** Short project summary. */
  readonly summary?: string
  /** Project icon key or emoji. */
  readonly icon?: string
  /** Project accent color key. */
  readonly color?: string
  /** Desired progress-update cadence. */
  readonly updateCadence?: string
}

/** Update request on the wire. */
export interface UpdateProjectRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change; `null` clears a nullable field. */
  readonly patch: {
    /** New title. */
    readonly title?: string
    /** New workflow status. */
    readonly status?: string
    /** New priority. */
    readonly priority?: string | null
    /** New lead. */
    readonly leadId?: string | null
    /** New team attribution; `null` clears it. */
    readonly teamId?: string | null
    /** New linked DSH workspace. */
    readonly dshWorkspaceId?: string | null
    /** Replacement labels. */
    readonly labels?: readonly string[]
    /** New summary; `null` clears it. */
    readonly summary?: string | null
    /** New icon key; `null` clears it. */
    readonly icon?: string | null
    /** New color key; `null` clears it. */
    readonly color?: string | null
    /** New update cadence; `null` clears it to off. */
    readonly updateCadence?: string | null
    /** New start date; `null` clears it and its resolution. */
    readonly startDate?: string | null
    /** New start resolution; `null` resets to day. */
    readonly startResolution?: string | null
    /** New target date; `null` clears it and its resolution. */
    readonly targetDate?: string | null
    /** New target resolution; `null` resets to day. */
    readonly targetResolution?: string | null
  }
}

/** Archive request on the wire. */
export interface ArchiveProjectRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
}

/** Unarchive request on the wire. */
export interface UnarchiveProjectRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Status for legacy archived rows; optional for normal archives. */
  readonly status?: string
}

/** Replace-roster request on the wire. */
export interface SetProjectMembersRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Complete replacement member set. */
  readonly memberIds: readonly string[]
}

/** Trash, restore or purge a project under its revision check. */
export interface ProjectTrashRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
}

/** One project resource link (document or external URL) as clients receive it. */
export interface ProjectExternalLinkDto {
  readonly id: string
  readonly provider: string
  readonly kind: string
  readonly externalId: string
  readonly url?: string
  readonly label?: string
}

/** Add one manual external link to a project. */
export interface AddProjectLinkRequest {
  readonly projectId: string
  readonly url: string
  readonly label?: string
  readonly requestId?: string
}

/** One saved view as clients receive it. */
export interface SavedViewDto {
  readonly id: string
  readonly workspaceId: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly name: string
  readonly config: SavedViewConfig
  readonly sortKey: string
  readonly rev: number
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Request one scope's saved views. */
export interface ListSavedViewsRequest {
  readonly scopeKind: string
  readonly scopeId: string
}

/** Create one saved view on the wire. */
export interface CreateSavedViewRequest {
  readonly requestId: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly name: string
  readonly config: SavedViewConfig
  readonly sortKey?: string
}

/** Update one saved view on the wire. */
export interface UpdateSavedViewRequest {
  readonly viewId: string
  readonly baseRev: number
  readonly patch: {
    readonly name?: string
    readonly config?: SavedViewConfig
    readonly sortKey?: string
  }
}

/** Delete one saved view on the wire. */
export interface DeleteSavedViewRequest {
  readonly viewId: string
  readonly baseRev: number
}

/** Reorder live saved views in one scope on the wire. */
export interface ReorderSavedViewsRequest {
  readonly scopeKind: string
  readonly scopeId: string
  readonly ids: readonly string[]
}

/** One milestone as list/detail reads expose it; state and progress are derived. */
export interface ProjectMilestoneDto {
  /** Milestone id, `MIL-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Owning project. */
  readonly projectId: string
  /** Display title. */
  readonly title: string
  /** Optional description Markdown projection. */
  readonly md?: string
  /** Metadata revision. */
  readonly rev: number
  /** Description revision. */
  readonly contentRev: number
  /** Manual order key inside the project. */
  readonly sortKey: string
  /** Optional target civil date. */
  readonly targetDate?: string
  /** Derived state: done, overdue, next (current focus) or open. */
  readonly state: "done" | "overdue" | "next" | "open"
  /** Derived work-item counts and ratio for items linked to this milestone. */
  readonly progress: ProjectProgressDto
  /** Creator member id. */
  readonly createdBy: string
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Milestone editor payload; block tree crosses only this editor-only shape. */
export interface ProjectMilestoneEditorDto {
  /** Milestone id. */
  readonly id: string
  /** Canonical Markdown projection. */
  readonly md: string
  /** Serialized block tree. */
  readonly blocksJson: string
  /** Description revision the editor read. */
  readonly contentRev: number
}

/** Create milestone request. */
export interface CreateMilestoneRequest {
  /** Idempotent request id. */
  readonly requestId: string
  /** Owning project. */
  readonly projectId: string
  /** Required title unique inside the project. */
  readonly title: string
  /** Optional target civil date `YYYY-MM-DD`. */
  readonly targetDate?: string
  /** Optional explicit order key: a non-negative decimal integer that is canonicalized to ten digits. */
  readonly sortKey?: string
  /** Optional Markdown description. */
  readonly md?: string
  /** Optional serialized block description (mutually exclusive with md). */
  readonly blocksJson?: string
}

/** Update milestone metadata under `baseRev`. */
export interface UpdateMilestoneRequest {
  /** Milestone id. */
  readonly milestoneId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change. */
  readonly patch: {
    /** New title. */
    readonly title?: string
    /** New target date; `null` clears it. */
    readonly targetDate?: string | null
  }
}

/** Replace milestone description under `baseContentRev`. */
export interface UpdateMilestoneContentRequest {
  /** Milestone id. */
  readonly milestoneId: string
  /** Description revision the caller read. */
  readonly baseContentRev: number
  /** Markdown channel. */
  readonly md?: string
  /** Serialized block channel. */
  readonly blocksJson?: string
}

/** Delete a milestone under `baseRev`. */
export interface DeleteMilestoneRequest {
  /** Milestone id. */
  readonly milestoneId: string
  /** Revision the caller read. */
  readonly baseRev: number
}

/** Reorder all live milestones in one project. */
export interface ReorderMilestonesRequest {
  /** Owning project. */
  readonly projectId: string
  /** Complete desired order of live milestone ids. */
  readonly ids: readonly string[]
}


/** One progress update as clients receive it; snapshot is frozen at publication. */
export interface ProjectUpdateDto {
  readonly id: string
  readonly workspaceId: string
  readonly projectId: string
  readonly authorId: string
  /** Reported health: on-track, at-risk or off-track. */
  readonly health: string
  /** Markdown projection. */
  readonly md?: string
  /** Metadata revision. */
  readonly rev: number
  /** Description revision. */
  readonly contentRev: number
  /** Frozen progress reading at first publication. */
  readonly snapshot: ProjectUpdateSnapshot
  /** Derived change from the previous live snapshot; absent when there is none. */
  readonly diff?: ProjectUpdateDiff
  /** Last edit instant, when edited. */
  readonly editedAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Update editor payload; block tree crosses only this editor-only shape. */
export interface ProjectUpdateEditorDto {
  readonly id: string
  readonly md: string
  readonly blocksJson: string
  readonly contentRev: number
}

/** Publish one update with a required health signal and optional body. */
export interface CreateProjectUpdateRequest {
  readonly requestId: string
  readonly projectId: string
  readonly health: string
  readonly md?: string
  readonly blocksJson?: string
}

/** Edit one update's health and/or body under both revisions. */
export interface UpdateProjectUpdateRequest {
  readonly updateId: string
  readonly baseRev: number
  readonly baseContentRev?: number
  readonly health?: string
  readonly md?: string
  readonly blocksJson?: string
}

/** Soft-delete one update under baseRev. */
export interface DeleteProjectUpdateRequest {
  readonly updateId: string
  readonly baseRev: number
}

/**
 * Project one stored update onto the wire shape.
 * @param record - stored update.
 * @returns DTO without blocks.
 */
export function toProjectUpdateDto(record: ProjectUpdateRecord, diff?: ProjectUpdateDiff): ProjectUpdateDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    projectId: record.projectId,
    authorId: record.authorId,
    health: record.health,
    rev: record.rev,
    contentRev: record.contentRev,
    snapshot: record.snapshot as ProjectUpdateSnapshot,
    ...(diff === undefined ? {} : { diff }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.md === undefined ? {} : { md: record.md }),
    ...(record.editedAt === undefined ? {} : { editedAt: record.editedAt }),
  }
}

/**
 * Project one local activity row onto the normalized project activity DTO.
 * @param row - stored activity row.
 * @returns wire activity item.
 */
export function toProjectActivityDto(row: {
  readonly seq: number
  readonly event: string
  readonly actorId: string
  readonly at: number
  readonly payload?: unknown
}, actorName?: string): ProjectActivityItemDto {
  return {
    id: `matter:activity:${String(row.seq)}`,
    source: "matter",
    kind: row.event === "comment/created" ? "comment" : "event",
    eventType: row.event,
    seq: row.seq,
    actorId: row.actorId,
    ...(actorName === undefined ? {} : { actorName }),
    at: row.at,
    ...(row.payload === undefined ? {} : { payloadJson: JSON.stringify(row.payload) }),
  }
}

/**
 * Project one stored saved view onto the wire shape.
 * @param record - stored view.
 * @returns wire DTO.
 */
export function toSavedViewDto(record: {
  readonly id: string
  readonly workspaceId: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly name: string
  readonly config: unknown
  readonly sortKey: string
  readonly rev: number
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
}): SavedViewDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    scopeKind: record.scopeKind,
    scopeId: record.scopeId,
    name: record.name,
    config: record.config as SavedViewConfig,
    sortKey: record.sortKey,
    rev: record.rev,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}
