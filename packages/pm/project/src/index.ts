/**
 * Project domain.
 *
 * A project is an outcome-bearing delivery unit: readable `PRJ-<n>` id, a
 * per-workspace key, a workflow status, roster, plan dates, labels and a pointer
 * to the Matter document that carries its overview. Archive is orthogonal to
 * workflow status. Every write runs in one transaction that also appends the
 * audit row, the outbox row and the search entry, so a reader never observes a
 * project without its history.
 *
 * Progress is derived from work items (`ISS-<n>`), never stored on the project.
 *
 * @module @matter/project
 */

import { createDocument } from "@matter/document"
import { assertTeamAssignable } from "@matter/team"
import {
  StorageError,
  type ActorContext,
  type MatterDb,
  type MatterTransaction,
  type ProjectPatch,
  type ProjectRecord,
} from "@matter/storage"
import {
  ISSUE_PRIORITIES,
  PROJECT_DATE_RESOLUTIONS,
  PROJECT_STATUSES,
  PROJECT_UPDATE_CADENCES,
  type IssuePriority,
  type ProjectDateResolution,
  type ProjectStatus,
  type ProjectUpdateCadence,
} from "@matter/vocab"

/** Clock used by the domain when the caller does not supply one. */
export type Clock = () => number

/** Options shared by every project operation. */
export interface ProjectOptions {
  /** Clock override, mainly for tests. */
  readonly now?: Clock
}

/** Input for {@link createProject}. */
export interface CreateProjectInput {
  /** Client-supplied request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Display title. */
  readonly title: string
  /** Short key; derived from the title when omitted. */
  readonly key?: string
  /** Initial workflow status; defaults to `planned`. */
  readonly status?: ProjectStatus
  /** Priority, when set. */
  readonly priority?: IssuePriority
  /** Lead member id, when assigned. */
  readonly leadId?: string
  /** Team the project belongs to, when any. */
  readonly teamId?: string
  /** Linked DSH workspace directory, when any. */
  readonly dshWorkspaceId?: string
  /** Flat project labels. */
  readonly labels?: readonly string[]
  /** Short project summary shown beside the title. */
  readonly summary?: string
  /** Project icon key or emoji. */
  readonly icon?: string
  /** Project accent color key. */
  readonly color?: string
  /** Progress-update cadence; `off` disables stale hints. */
  readonly updateCadence?: ProjectUpdateCadence
  /** Planned start civil date, when set. */
  readonly startDate?: string
  /** Granularity of the start date; defaults to day. */
  readonly startResolution?: ProjectDateResolution
  /** Planned target civil date, when set. */
  readonly targetDate?: string
  /** Granularity of the target date; defaults to day. */
  readonly targetResolution?: ProjectDateResolution
  /** Additional roster member ids; an existing caller identity is added too. */
  readonly members?: readonly string[]
  /** Extension fields without a column. */
  readonly props?: unknown
}

/** Result of {@link createProject}. */
export interface CreateProjectResult {
  /** Stored project. */
  readonly project: ProjectRecord
  /** `true` when the request id had already been served. */
  readonly replayed: boolean
}

/** Input for {@link updateProject}. */
export interface UpdateProjectInput {
  /** Project to change. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change. */
  readonly patch: {
    readonly title?: string
    readonly status?: ProjectStatus
    readonly priority?: IssuePriority | null
    readonly leadId?: string | null
    readonly teamId?: string | null
    readonly dshWorkspaceId?: string | null
    readonly labels?: readonly string[]
    readonly summary?: string | null
    readonly icon?: string | null
    readonly color?: string | null
    readonly updateCadence?: ProjectUpdateCadence | null
    readonly startDate?: string | null
    readonly startResolution?: ProjectDateResolution | null
    readonly targetDate?: string | null
    readonly targetResolution?: ProjectDateResolution | null
    readonly props?: unknown
  }
}

/** Input for {@link setProjectMembers}. */
export interface SetProjectMembersInput {
  /** Project whose roster changes. */
  readonly projectId: string
  /** Revision of the project the caller read. */
  readonly baseRev: number
  /** Complete replacement member set. */
  readonly memberIds: readonly string[]
}

/** Input for {@link unarchiveProject}. */
export interface UnarchiveProjectInput {
  /** Archived project. */
  readonly projectId: string
  /** Revision of the archived project the caller read. */
  readonly baseRev: number
  /** Workflow status to restore; required for legacy rows whose status was `archived`. */
  readonly status?: ProjectStatus
}

/** Derived project progress counts. */
export interface ProjectProgress {
  /** All live work items assigned to the project, including excluded ones. */
  readonly total: number
  /** Denominator: all assigned items except canceled/duplicate. */
  readonly scope: number
  /** Items in done. */
  readonly completed: number
  /** Items in in_progress or in_review. */
  readonly started: number
  /** Items in backlog or todo. */
  readonly unstarted: number
  /** Canceled plus duplicate items. */
  readonly excluded: number
  /** Canceled work items. */
  readonly canceled: number
  /** Duplicate work items. */
  readonly duplicate: number
  /** completed / scope, or null when scope is zero. */
  readonly progress: number | null
}

/** Mutable working copy of the readonly storage patch during normalization. */
type MutablePatch = { -readonly [K in keyof ProjectPatch]: ProjectPatch[K] }

/** Longest accepted project title. */
const MAX_TITLE = 200

/** Idempotency scope for project creation. */
const CREATE_SCOPE = "project.create"

/** Legacy status written by pre-v10 archiveProject; read-only after migration. */
const LEGACY_ARCHIVED = "archived"

/** Statuses an issue can move through, grouped for progress. */
const EXCLUDED_ISSUE_STATUSES = new Set(["canceled", "duplicate"])
const STARTED_ISSUE_STATUSES = new Set(["in_progress", "in_review"])
const UNSTARTED_ISSUE_STATUSES = new Set(["backlog", "todo"])

/**
 * Create a project together with its empty Matter overview document.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - request id, title and optional plan fields.
 * @param options - clock override.
 * @returns the stored project and whether this was a replay.
 */
export function createProject(
  db: MatterDb,
  actor: ActorContext,
  input: CreateProjectInput,
  options: ProjectOptions = {},
): CreateProjectResult {
  const title = requireTitle(input.title)
  const priority = input.priority === undefined ? undefined : requirePriority(input.priority)
  const status = input.status === undefined ? "planned" : requireStatus(input.status)
  const labels = input.labels === undefined ? [] : normalizeLabels(input.labels)
  const start = resolveDatePair(input.startDate, input.startResolution, "start")
  const target = resolveDatePair(input.targetDate, input.targetResolution, "target")
  const summary = input.summary === undefined ? undefined : requireSummary(input.summary)
  const icon = input.icon === undefined ? undefined : requireDisplayKey(input.icon, "icon")
  const color = input.color === undefined ? undefined : requireDisplayKey(input.color, "color")
  const updateCadence = input.updateCadence === undefined ? undefined : requireUpdateCadence(input.updateCadence)
  const now = (options.now ?? Date.now)()
  requireRequestId(input.requestId)
  if (input.leadId !== undefined) requireNonBlank(input.leadId, "leadId")
  if (input.teamId !== undefined) requireNonBlank(input.teamId, "teamId")
  if (input.dshWorkspaceId !== undefined) requireNonBlank(input.dshWorkspaceId, "dshWorkspaceId")

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return { project: parseProject(cached), replayed: true }

    assertLeadKnown(tx, actor, input.leadId)
    assertTeamAssignable(tx, actor.workspaceId, input.teamId)
    const requestedMembers = input.members === undefined ? [] : uniqueIds(input.members)
    for (const memberId of requestedMembers) assertMemberKnown(tx, actor, memberId)

    const sequence = tx.sequences.next("project")
    const id = `PRJ-${String(sequence)}`
    const key = input.key === undefined ? deriveKey(title, sequence, tx.projects.list(actor.workspaceId)) : requireKey(input.key)
    assertKeyFree(tx.projects.list(actor.workspaceId), key)

    // The overview is a normal Matter document; the pointer is the only thing
    // the project row owns. Both rows commit or roll back together.
    const overview = createDocument(db, actor, {
      requestId: `project:${id}:overview`,
      kind: "doc",
      source: "matter",
      title,
      projectId: id,
    }, { now: () => now })

    const lifecycle = initialLifecycle(status, now)
    const autoStart = status === "active" && start.date === undefined
    tx.projects.insert({
      id,
      workspaceId: actor.workspaceId,
      key,
      title,
      status,
      labels,
      overviewDocumentId: overview.id,
      createdAt: now,
      ...lifecycle,
      ...(priority === undefined ? {} : { priority }),
      ...(input.leadId === undefined ? {} : { leadId: input.leadId }),
      ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
      ...(input.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.dshWorkspaceId }),
      ...(summary === undefined ? {} : { summary }),
      ...(icon === undefined ? {} : { icon }),
      ...(color === undefined ? {} : { color }),
      ...(updateCadence === undefined ? {} : { updateCadence }),
      ...(start.date === undefined
        ? (autoStart ? { startDate: civilToday(now), startResolution: "day" } : {})
        : { startDate: start.date, startResolution: start.resolution }),
      ...(target.date === undefined ? {} : { targetDate: target.date, targetResolution: target.resolution }),
      ...(input.props === undefined ? {} : { props: input.props }),
    })
    const project = requireStored(tx.projects.get(id), id)

    const roster = new Set(requestedMembers)
    if (memberKnown(tx, actor.workspaceId, actor.actorId)) roster.add(actor.actorId)
    if (roster.size > 0) tx.projectMembers.replace(id, [...roster], actor.actorId, now)

    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/created",
      actorId: actor.actorId,
      at: project.createdAt,
      uid: input.requestId,
      payload: {
        title: project.title,
        key: project.key,
        status: project.status,
        overviewDocumentId: overview.id,
        ...(autoStart ? { autoStart: true } : {}),
        ...(project.startDate === undefined ? {} : { startDate: project.startDate }),
        ...(project.targetDate === undefined ? {} : { targetDate: project.targetDate }),
      },
    })
    tx.outbox.append({
      type: "project/created",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title: project.title, key: project.key, overviewDocumentId: overview.id },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: "" })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(project), now)
    return { project, replayed: false }
  })
}

/**
 * Update project metadata under a revision check.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id, baseRev and patch.
 * @param options - clock override.
 * @returns the updated project.
 */
export function updateProject(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateProjectInput,
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    assertWritable(current)

    const patch: MutablePatch = {}
    if (input.patch.title !== undefined) patch.title = requireTitle(input.patch.title)
    if (input.patch.priority !== undefined) {
      patch.priority = input.patch.priority === null ? null : requirePriority(input.patch.priority)
    }
    if (input.patch.leadId !== undefined) {
      if (input.patch.leadId === null) patch.leadId = null
      else {
        requireNonBlank(input.patch.leadId, "leadId")
        assertLeadKnown(tx, actor, input.patch.leadId)
        patch.leadId = input.patch.leadId
      }
    }
    if (input.patch.dshWorkspaceId !== undefined) {
      if (input.patch.dshWorkspaceId === null) patch.dshWorkspaceId = null
      else {
        requireNonBlank(input.patch.dshWorkspaceId, "dshWorkspaceId")
        patch.dshWorkspaceId = input.patch.dshWorkspaceId
      }
    }
    if (input.patch.teamId !== undefined) {
      if (input.patch.teamId === null) patch.teamId = null
      else {
        requireNonBlank(input.patch.teamId, "teamId")
        assertTeamAssignable(tx, actor.workspaceId, input.patch.teamId)
        patch.teamId = input.patch.teamId
      }
    }
    if (input.patch.labels !== undefined) patch.labels = normalizeLabels(input.patch.labels)
    if (input.patch.summary !== undefined) {
      patch.summary = input.patch.summary === null ? null : requireSummary(input.patch.summary)
    }
    if (input.patch.icon !== undefined) {
      patch.icon = input.patch.icon === null ? null : requireDisplayKey(input.patch.icon, "icon")
    }
    if (input.patch.color !== undefined) {
      patch.color = input.patch.color === null ? null : requireDisplayKey(input.patch.color, "color")
    }
    if (input.patch.updateCadence !== undefined) {
      patch.updateCadence = input.patch.updateCadence === null ? null : requireUpdateCadence(input.patch.updateCadence)
    }
    if (input.patch.props !== undefined) patch.props = input.patch.props

    const start = patchDatePair(current, "start", input.patch.startDate, input.patch.startResolution)
    Object.assign(patch, start)
    const target = patchDatePair(current, "target", input.patch.targetDate, input.patch.targetResolution)
    Object.assign(patch, target)

    let autoStart = false
    if (input.patch.status !== undefined) {
      const nextStatus = requireStatus(input.patch.status)
      Object.assign(patch, lifecycleForChange(current, nextStatus, now))
      if (nextStatus === "active" && current.startDate === undefined && input.patch.startDate === undefined) {
        patch.startDate = civilToday(now)
        patch.startResolution = "day"
        autoStart = true
      }
    }

    if (Object.keys(patch).length === 0) {
      throw new StorageError("storage/invalid-request", "project update carries no fields")
    }

    const project = tx.projects.update(input.projectId, input.baseRev, patch, now)
    const fields = fieldDiff(current, project)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:changed:${String(project.rev)}`,
      payload: { fields, ...(autoStart ? { autoStart: true } : {}) },
    })
    tx.outbox.append({
      type: "project/changed",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { fields },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: "" })
    return project
  })
}

/**
 * Replace the project roster. Membership is an audience, not an authorization
 * grant; the project revision still advances so concurrent editors conflict.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id, baseRev and next member ids.
 * @param options - clock override.
 * @returns the updated project.
 */
export function setProjectMembers(
  db: MatterDb,
  actor: ActorContext,
  input: SetProjectMembersInput,
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    assertWritable(current)
    const members = uniqueIds(input.memberIds)
    if (members.length > 200) throw invalid("project roster exceeds 200 members")
    for (const memberId of members) assertMemberKnown(tx, actor, memberId)
    if (current.leadId !== undefined && !members.includes(current.leadId)) {
      throw invalid(`project lead ${current.leadId} must stay in the roster; change the lead first`)
    }
    const before = tx.projectMembers.list(input.projectId).map(member => member.memberId)
    const added = members.filter(member => !before.includes(member))
    const removed = before.filter(member => !members.includes(member))
    if (added.length === 0 && removed.length === 0) {
      if (current.rev !== input.baseRev) {
        throw new StorageError("storage/conflict", `project ${current.id} is at rev ${String(current.rev)}, not ${String(input.baseRev)}`, {
          cause: { id: current.id, rev: current.rev, baseRev: input.baseRev },
        })
      }
      return current
    }
    tx.projectMembers.replace(input.projectId, members, actor.actorId, now)
    // Membership lives in its own table; update with an empty patch still bumps the root rev.
    const project = tx.projects.update(input.projectId, input.baseRev, {}, now)
    const fields = { members: { from: before, to: members } }
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:members:${String(project.rev)}`,
      payload: { fields },
    })
    tx.outbox.append({
      type: "project/changed",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { fields },
    })
    return project
  })
}

/**
 * List one project's roster in addition order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - project id.
 * @returns member ids.
 */
export function listProjectMembers(db: MatterDb, workspaceId: string, projectId: string): readonly string[] {
  return db.read(tx => {
    const project = tx.projects.get(projectId)
    if (project === undefined || project.workspaceId !== workspaceId) {
      throw new StorageError("storage/not-found", `no project ${projectId}`)
    }
    return tx.projectMembers.list(projectId).map(member => member.memberId)
  })
}

/**
 * Archive a project by stamping `archivedAt`; workflow status is preserved.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id and revision.
 * @param options - clock override.
 * @returns the archived project.
 */
export function archiveProject(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly projectId: string; readonly baseRev: number },
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    if (current.deletedAt !== undefined) throw projectTrashed(current)
    if (isArchived(current)) throw invalid(`project ${current.id} is already archived`)
    const project = tx.projects.update(input.projectId, input.baseRev, { archivedAt: now }, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/archived",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:archived:${String(project.rev)}`,
      payload: { status: project.status, archivedAt: now },
    })
    tx.outbox.append({
      type: "project/archived",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { status: project.status, archivedAt: now },
    })
    tx.search.remove("project", project.id)
    return project
  })
}

/**
 * Restore an archived project. Archived rows created before layout v10 have
 * `status = 'archived'` instead of a preserved workflow status, so they must
 * choose a status explicitly; never guess one.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id, revision and optional status.
 * @param options - clock override.
 * @returns the restored project.
 */
export function unarchiveProject(
  db: MatterDb,
  actor: ActorContext,
  input: UnarchiveProjectInput,
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    if (current.deletedAt !== undefined) throw projectTrashed(current)
    if (!isArchived(current)) throw invalid(`project ${current.id} is not archived`)
    const patch: MutablePatch = { archivedAt: null }
    if (current.status === LEGACY_ARCHIVED) {
      if (input.status === undefined) throw invalid(`project ${current.id} is a legacy archived row; choose a status to restore it`)
      const nextStatus = requireStatus(input.status)
      Object.assign(patch, lifecycleForChange({ ...current, status: "planned" }, nextStatus, now))
      patch.status = nextStatus
    } else if (input.status !== undefined) {
      const nextStatus = requireStatus(input.status)
      Object.assign(patch, lifecycleForChange(current, nextStatus, now))
    }
    const project = tx.projects.update(input.projectId, input.baseRev, patch, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/unarchived",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:unarchived:${String(project.rev)}`,
      payload: { status: project.status },
    })
    tx.outbox.append({
      type: "project/unarchived",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { status: project.status },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: "" })
    return project
  })
}

/**
 * Trash a project, hiding it from default lists while keeping its facts.
 * Archive stays orthogonal: trashing does not change workflow status.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id and revision.
 * @param options - clock override.
 * @returns the trashed project.
 */
export function trashProject(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly projectId: string; readonly baseRev: number },
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    if (current.deletedAt !== undefined) throw invalid(`project ${current.id} is already trashed`)
    const project = tx.projects.update(input.projectId, input.baseRev, { deletedAt: now }, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/trashed",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:trashed:${String(project.rev)}`,
      payload: { deletedAt: now },
    })
    tx.outbox.append({
      type: "project/trashed",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { deletedAt: now },
    })
    tx.search.remove("project", project.id)
    return project
  })
}

/**
 * Restore a trashed project.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id and revision.
 * @param options - clock override.
 * @returns the restored project.
 */
export function restoreProject(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly projectId: string; readonly baseRev: number },
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    if (current.deletedAt === undefined) throw invalid(`project ${current.id} is not trashed`)
    const project = tx.projects.update(input.projectId, input.baseRev, { deletedAt: null }, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/restored",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:restored:${String(project.rev)}`,
      payload: { restoredAt: now },
    })
    tx.outbox.append({
      type: "project/restored",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { restoredAt: now },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: project.summary ?? "" })
    return project
  })
}

/**
 * Permanently purge a trashed project. Refuses while any work item references
 * the project or any live document other than the project overview remains;
 * purging soft-deletes the overview, milestones, updates and roster and clears
 * saved views and external links inside one transaction so no dangling
 * references survive.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id and revision.
 * @param options - clock override.
 * @returns the purged project row as it stood before removal.
 */
export function purgeProject(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly projectId: string; readonly baseRev: number },
  options: ProjectOptions = {},
): ProjectRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireStored(tx.projects.get(input.projectId), input.projectId)
    assertSameWorkspace(current, actor)
    if (current.deletedAt === undefined) throw invalid(`project ${current.id} must be trashed before purge`)
    const issues = tx.issues.list(actor.workspaceId, { includeDeleted: true, projectId: current.id })
    if (issues.length > 0) throw invalid(`project ${current.id} still has work items; move them before purging`)
    const liveDocs = tx.documents.list(actor.workspaceId)
      .filter(doc => doc.projectId === current.id && doc.id !== current.overviewDocumentId)
    if (liveDocs.length > 0) throw invalid(`project ${current.id} still has documents; move them before purging`)
    if (current.overviewDocumentId !== undefined) {
      const overview = tx.documents.get(current.overviewDocumentId)
      if (overview !== undefined && overview.deletedAt === undefined) tx.documents.softDelete(overview.id, now)
    }
    for (const milestone of tx.projectMilestones.list(actor.workspaceId, current.id)) {
      tx.projectMilestones.softDelete(milestone.id, milestone.rev, now, now)
    }
    for (const update of tx.projectUpdates.list(actor.workspaceId, current.id)) {
      tx.projectUpdates.softDelete(update.id, update.rev, now, now)
    }
    tx.projectMembers.replace(current.id, [], actor.actorId, now)
    tx.savedViews.deleteForScope(actor.workspaceId, "project", current.id)
    tx.externalLinks.deleteForEntity(actor.workspaceId, "project", current.id)
    if (current.rev !== input.baseRev) {
      throw new StorageError("storage/conflict", `project ${current.id} is at rev ${String(current.rev)}, not ${String(input.baseRev)}`, {
        cause: { id: current.id, rev: current.rev, baseRev: input.baseRev },
      })
    }
    tx.projects.delete(current.id)
    tx.activity.append({
      entityKind: "project",
      entityId: current.id,
      event: "project/purged",
      actorId: actor.actorId,
      at: now,
      uid: `${current.id}:purged:${String(now)}`,
      payload: { key: current.key, title: current.title },
    })
    tx.outbox.append({
      type: "project/purged",
      entityKind: "project",
      entityId: current.id,
      rev: current.rev,
      actorId: actor.actorId,
      at: now,
      payload: { key: current.key, title: current.title },
    })
    tx.search.remove("project", current.id)
    return current
  })
}

/**
 * Read one project.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - project id.
 * @returns the project.
 * @throws StorageError `storage/not-found` when absent or owned elsewhere.
 */
export function getProject(db: MatterDb, workspaceId: string, projectId: string): ProjectRecord {
  return db.read(tx => {
    const project = tx.projects.get(projectId)
    if (project === undefined || project.workspaceId !== workspaceId) {
      throw new StorageError("storage/not-found", `no project ${projectId}`)
    }
    return project
  })
}

/**
 * List a workspace's projects in creation order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param options - archived rows are hidden by default; pass `includeArchived: true` to see them.
 * @returns projects.
 */
export function listProjects(
  db: MatterDb,
  workspaceId: string,
  options: { readonly includeDeleted?: boolean; readonly includeArchived?: boolean } = {},
): readonly ProjectRecord[] {
  return db.read(tx => tx.projects.list(workspaceId, {
    ...(options.includeDeleted === undefined ? {} : { includeDeleted: options.includeDeleted }),
    includeArchived: options.includeArchived ?? false,
  }))
}

/**
 * Derive progress for one project from its live work items.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - project id.
 * @returns counts and nullable ratio.
 */
export function getProjectProgress(db: MatterDb, workspaceId: string, projectId: string): ProjectProgress {
  return db.read(tx => summarizeIssues(tx.issues.list(workspaceId), projectId))
}

/**
 * Pure progress aggregation shared by DTO reads, snapshots and tests.
 * @param issues - workspace work items (deleted rows already excluded by the store).
 * @param projectId - project to aggregate.
 * @returns counts and nullable ratio.
 */
export function summarizeIssues(
  issues: readonly { readonly projectId?: string; readonly status: string; readonly deletedAt?: number }[],
  projectId: string,
): ProjectProgress {
  let completed = 0
  let started = 0
  let unstarted = 0
  let canceled = 0
  let duplicate = 0
  let total = 0
  for (const issue of issues) {
    if (issue.projectId !== projectId || issue.deletedAt !== undefined) continue
    total += 1
    if (issue.status === "done") completed += 1
    else if (issue.status === "canceled") canceled += 1
    else if (issue.status === "duplicate") duplicate += 1
    else if (STARTED_ISSUE_STATUSES.has(issue.status)) started += 1
    else if (UNSTARTED_ISSUE_STATUSES.has(issue.status)) unstarted += 1
  }
  const scope = completed + started + unstarted
  return {
    total,
    scope,
    completed,
    started,
    unstarted,
    excluded: canceled + duplicate,
    canceled,
    duplicate,
    progress: scope > 0 ? completed / scope : null,
  }
}

/**
 * Validate and trim a title.
 * @param raw - caller title.
 * @returns the trimmed title.
 */
function requireTitle(raw: string): string {
  const title = raw.trim()
  if (title === "") throw invalid("project title must not be blank")
  if (title.length > MAX_TITLE) throw invalid(`project title exceeds ${String(MAX_TITLE)} characters`)
  return title
}

/**
 * Validate a request id.
 * @param requestId - caller id.
 */
function requireRequestId(requestId: string): void {
  if (requestId.trim() === "") throw invalid("requestId must not be blank")
}

/**
 * Validate priority membership.
 * @param priority - caller priority.
 * @returns the priority.
 */
function requirePriority(priority: string): IssuePriority {
  const match = ISSUE_PRIORITIES.find(candidate => candidate === priority)
  if (match === undefined) throw invalid(`unknown priority ${JSON.stringify(priority)}; expected ${ISSUE_PRIORITIES.join(", ")}`)
  return match
}

/**
 * Validate a writable workflow status.
 * @param status - candidate.
 * @returns the status.
 */
export function requireStatus(status: string): ProjectStatus {
  const match = PROJECT_STATUSES.find(candidate => candidate === status)
  if (match === undefined) throw invalid(`unknown project status ${JSON.stringify(status)}; expected ${PROJECT_STATUSES.join(", ")}`)
  return match
}

/**
 * Validate a date resolution.
 * @param value - candidate.
 * @returns the resolution.
 */
function requireResolution(value: string): ProjectDateResolution {
  const match = PROJECT_DATE_RESOLUTIONS.find(candidate => candidate === value)
  if (match === undefined) throw invalid(`unknown date resolution ${JSON.stringify(value)}`)
  return match
}

/**
 * Validate a non-blank id-like field.
 * @param value - raw value.
 * @param field - field name for the message.
 * @returns trimmed value.
 */
function requireNonBlank(value: string, field: string): string {
  const trimmed = value.trim()
  if (trimmed === "") throw invalid(`${field} must not be blank`)
  return trimmed
}

/**
 * Validate a project summary: trim, cap length.
 * @param raw - caller summary.
 * @returns normalized summary.
 */
function requireSummary(raw: string): string {
  if (typeof raw !== "string") throw invalid("project summary must be a string")
  const trimmed = raw.trim()
  if (trimmed.length > 500) throw invalid("project summary exceeds 500 characters")
  return trimmed
}

/**
 * Validate a short display key such as icon or color.
 * @param raw - caller value.
 * @param field - field name for messages.
 * @returns trimmed value.
 */
function requireDisplayKey(raw: string, field: string): string {
  const trimmed = requireNonBlank(raw, field)
  if (trimmed.length > 64) throw invalid(`project ${field} exceeds 64 characters`)
  return trimmed
}

/**
 * Validate an update cadence value.
 * @param raw - caller cadence.
 * @returns validated cadence.
 */
function requireUpdateCadence(raw: string): ProjectUpdateCadence {
  const match = PROJECT_UPDATE_CADENCES.find(candidate => candidate === raw)
  if (match === undefined) throw invalid(`unknown update cadence ${JSON.stringify(raw)}; expected ${PROJECT_UPDATE_CADENCES.join(", ")}`)
  return match
}

/**
 * Current civil date `YYYY-MM-DD` in UTC for a timestamp.
 * @param now - epoch milliseconds.
 * @returns civil date.
 */
function civilToday(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/**
 * Normalize labels: trim, drop blanks, dedupe preserving first order.
 * @param raw - caller labels.
 * @returns normalized labels.
 */
function normalizeLabels(raw: readonly string[]): readonly string[] {
  if (raw.length > 100) throw invalid("project labels exceed 100 entries")
  const out: string[] = []
  for (const value of raw) {
    if (typeof value !== "string") throw invalid("project labels must be strings")
    const trimmed = value.trim()
    if (trimmed === "") continue
    if (trimmed.length > 64) throw invalid("project label exceeds 64 characters")
    if (!out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

/**
 * Normalize a civil date to the first day of its resolution period.
 * @param raw - `YYYY-MM-DD`.
 * @param resolution - granularity.
 * @returns canonical civil date.
 */
export function normalizePlanDate(raw: string, resolution: ProjectDateResolution): string {
  const parsed = parseCivilDate(raw)
  switch (resolution) {
    case "day": return formatCivil(parsed.year, parsed.month, parsed.day)
    case "month": return formatCivil(parsed.year, parsed.month, 1)
    case "quarter": return formatCivil(parsed.year, Math.floor((parsed.month - 1) / 3) * 3 + 1, 1)
    case "half_year": return formatCivil(parsed.year, parsed.month <= 6 ? 1 : 7, 1)
    case "year": return formatCivil(parsed.year, 1, 1)
  }
}

/**
 * Parse and validate a real Gregorian civil date.
 * @param raw - `YYYY-MM-DD`.
 * @returns parts.
 */
function parseCivilDate(raw: string): { readonly year: number; readonly month: number; readonly day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (match === null) throw invalid(`date ${JSON.stringify(raw)} must use YYYY-MM-DD`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) throw invalid(`date ${JSON.stringify(raw)} is not a real civil date`)
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw invalid(`date ${JSON.stringify(raw)} is not a real civil date`)
  }
  return { year, month, day }
}

/**
 * Format civil date parts.
 * @param year - year.
 * @param month - 1-12.
 * @param day - day.
 * @returns canonical string.
 */
function formatCivil(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

/**
 * Resolve a create-time date/resolution pair.
 * @param date - optional date.
 * @param resolution - optional resolution.
 * @param label - start or target for messages.
 * @returns normalized pair or empty.
 */
function resolveDatePair(
  date: string | undefined,
  resolution: ProjectDateResolution | undefined,
  label: string,
): { readonly date?: string; readonly resolution?: ProjectDateResolution } {
  if (date === undefined) {
    if (resolution !== undefined) throw invalid(`${label}Resolution requires ${label}Date`)
    return {}
  }
  const chosen = resolution === undefined ? "day" : requireResolution(resolution)
  return { date: normalizePlanDate(date, chosen), resolution: chosen }
}

/**
 * Build patch fields for a date/resolution update on an existing row.
 * @param current - stored project.
 * @param label - start or target.
 * @param date - requested date or null.
 * @param resolution - requested resolution or null.
 * @returns storage patch fields.
 */
function patchDatePair(
  current: ProjectRecord,
  label: "start" | "target",
  date: string | null | undefined,
  resolution: ProjectDateResolution | null | undefined,
): ProjectPatch {
  const dateKey = label === "start" ? "startDate" : "targetDate"
  const resKey = label === "start" ? "startResolution" : "targetResolution"
  const currentDate = current[dateKey]
  const patch: Record<string, unknown> = {}
  if (date === null) {
    patch[dateKey] = null
    patch[resKey] = null
    if (resolution !== undefined && resolution !== null) throw invalid(`${label}Resolution cannot accompany a cleared ${label}Date`)
    return patch as ProjectPatch
  }
  if (date === undefined) {
    if (resolution === undefined) return patch as ProjectPatch
    if (currentDate === undefined) {
      if (resolution === null) return patch as ProjectPatch
      throw invalid(`${label}Resolution requires an existing ${label}Date`)
    }
    const chosen = resolution === null ? "day" : requireResolution(resolution)
    patch[resKey] = chosen
    patch[dateKey] = normalizePlanDate(currentDate, chosen)
    return patch as ProjectPatch
  }
  const chosen = resolution === null || resolution === undefined ? "day" : requireResolution(resolution)
  patch[dateKey] = normalizePlanDate(date, chosen)
  patch[resKey] = chosen
  return patch as ProjectPatch
}

/**
 * Initial lifecycle timestamps for a created project.
 * @param status - initial status.
 * @param now - creation instant.
 * @returns timestamp fields.
 */
function initialLifecycle(status: ProjectStatus, now: number): Partial<ProjectRecord> {
  if (status === "active") return { startedAt: now }
  if (status === "completed") return { completedAt: now }
  if (status === "canceled") return { canceledAt: now }
  return {}
}

/**
 * Lifecycle timestamp changes for moving to a status.
 * @param current - stored project.
 * @param next - validated next status.
 * @param now - write instant.
 * @returns patch fields, including `status` when it changes.
 */
function lifecycleForChange(current: ProjectRecord, next: ProjectStatus, now: number): ProjectPatch {
  if (current.status === next) return {}
  const patch: MutablePatch = { status: next }
  if (next === "active" && current.startedAt === undefined) patch.startedAt = now
  if (next === "completed") {
    patch.completedAt = current.completedAt ?? now
    patch.canceledAt = null
  } else if (next === "canceled") {
    patch.canceledAt = current.canceledAt ?? now
    patch.completedAt = null
  } else {
    patch.completedAt = null
    patch.canceledAt = null
  }
  return patch
}

/**
 * Whether a project is archived, including legacy rows whose status was archived.
 * @param project - stored project.
 * @returns true when archived.
 */
export function isArchived(project: ProjectRecord): boolean {
  return project.archivedAt !== undefined || project.status === LEGACY_ARCHIVED
}

/**
 * Build the stable wire-mapped failure for writes against a trashed project.
 * @param project - stored project.
 * @returns invalid-request StorageError carrying the project/trashed reason.
 */
function projectTrashed(project: ProjectRecord): StorageError {
  return new StorageError("storage/invalid-request", `project ${project.id} is trashed; restore it before editing`, {
    cause: { reason: "project/trashed", projectId: project.id },
  })
}

/**
 * Refuse metadata/member changes on a trashed or archived project.
 * @param project - stored project.
 */
function assertWritable(project: ProjectRecord): void {
  if (project.deletedAt !== undefined) throw projectTrashed(project)
  if (isArchived(project)) throw invalid(`project ${project.id} is archived; unarchive it before editing`)
}

/**
 * Refuse cross-workspace access.
 * @param project - stored project.
 * @param actor - acting principal.
 */
function assertSameWorkspace(project: ProjectRecord, actor: ActorContext): void {
  if (project.workspaceId !== actor.workspaceId) throw new StorageError("storage/not-found", `no project ${project.id}`)
}

/**
 * Whether a workspace has any seeded member rows.
 * @param tx - transaction.
 * @param workspaceId - workspace.
 * @returns true when identity rows exist.
 */
function workspaceHasMembers(tx: MatterTransaction, workspaceId: string): boolean {
  return tx.workspaces.listMembers(workspaceId).length > 0
}

/**
 * Whether an id is an active workspace member.
 * @param tx - transaction.
 * @param workspaceId - workspace.
 * @param id - account id.
 * @returns true when found.
 */
function memberKnown(tx: MatterTransaction, workspaceId: string, id: string): boolean {
  return tx.workspaces.listMembers(workspaceId).some(member => member.userId === id)
}

/**
 * Validate a member when the workspace has seeded identity rows; owner-only
 * databases without member rows keep accepting the local owner principal.
 * @param tx - transaction.
 * @param actor - acting principal.
 * @param id - candidate member id.
 */
function assertMemberKnown(tx: MatterTransaction, actor: ActorContext, id: string): void {
  if (!workspaceHasMembers(tx, actor.workspaceId)) return
  if (!memberKnown(tx, actor.workspaceId, id)) throw invalid(`member ${id} does not belong to workspace ${actor.workspaceId}`)
}

/**
 * Validate an optional lead id.
 * @param tx - transaction.
 * @param actor - acting principal.
 * @param leadId - candidate lead.
 */
function assertLeadKnown(tx: MatterTransaction, actor: ActorContext, leadId: string | undefined): void {
  if (leadId === undefined) return
  assertMemberKnown(tx, actor, leadId)
}

/**
 * Dedupe non-blank member ids preserving order.
 * @param ids - raw ids.
 * @returns unique trimmed ids.
 */
function uniqueIds(ids: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of ids) {
    const id = requireNonBlank(raw, "memberId")
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Require a valid non-blank key.
 * @param raw - explicit key.
 * @returns normalized uppercase key.
 */
function requireKey(raw: string): string {
  const key = raw.trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9-]{1,15}$/.test(key)) throw invalid(`project key ${JSON.stringify(raw)} must match [A-Z][A-Z0-9-]{1,15}`)
  return key
}

/**
 * Derive a key from the title, keeping it unique among live projects.
 * @param title - project title.
 * @param sequence - allocated project number.
 * @param existing - live projects in the workspace.
 * @returns a free key.
 */
function deriveKey(title: string, sequence: number, existing: readonly ProjectRecord[]): string {
  const ascii = title
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const base = (ascii.split("-")[0] ?? "").slice(0, 8) || "PRJ"
  const taken = new Set(existing.filter(project => project.deletedAt === undefined).map(project => project.key))
  let candidate = base
  let suffix = 1
  while (taken.has(candidate)) {
    candidate = `${base}-${String(suffix === 1 ? sequence : sequence * 10 + suffix)}`
    suffix += 1
    if (suffix > 50) candidate = `${base}-${String(sequence)}-${String(suffix)}`
  }
  return candidate
}

/**
 * Refuse a key already used by a live project.
 * @param existing - live projects in the workspace.
 * @param key - candidate key.
 */
function assertKeyFree(existing: readonly ProjectRecord[], key: string): void {
  if (existing.some(project => project.deletedAt === undefined && project.key === key)) {
    throw invalid(`project key ${key} is already used in this workspace`)
  }
}

/**
 * Ensure a row exists.
 * @param project - read result.
 * @param projectId - requested id.
 * @returns the row.
 */
function requireStored(project: ProjectRecord | undefined, projectId: string): ProjectRecord {
  if (project === undefined) throw new StorageError("storage/not-found", `no project ${projectId}`)
  return project
}

/**
 * Diff two versions for the event payload.
 * @param before - previous row.
 * @param after - current row.
 * @returns changed fields with values before and after.
 */
function fieldDiff(before: ProjectRecord, after: ProjectRecord): Record<string, { from: unknown; to: unknown }> {
  const diff: Record<string, { from: unknown; to: unknown }> = {}
  const keys: (keyof ProjectRecord)[] = [
    "title", "status", "priority", "leadId", "dshWorkspaceId", "labels",
    "summary", "icon", "color", "updateCadence", "deletedAt",
    "startDate", "startResolution", "targetDate", "targetResolution",
    "startedAt", "completedAt", "canceledAt", "archivedAt", "overviewDocumentId",
  ]
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) diff[key] = { from: before[key], to: after[key] }
  }
  return diff
}

/**
 * Parse a cached project record.
 * @param json - stored JSON.
 * @returns the project.
 */
function parseProject(json: string): ProjectRecord {
  return JSON.parse(json) as ProjectRecord
}

/**
 * Build one invalid-request failure.
 * @param message - human message.
 * @returns failure.
 */
function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}

// Project milestones share the project bounded context.
export * from "./milestones.ts"

// Project progress updates and frozen health snapshots share the bounded context.
export * from "./updates.ts"
