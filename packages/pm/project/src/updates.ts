/**
 * Project progress updates: append-oriented reports carrying a health signal and
 * a rich body. The progress snapshot is captured from work items and milestones
 * inside the creating transaction and never recalculated on later edits.
 *
 * @module @matter/project/updates
 */

import { exportMarkdown, type Block } from "@matter/blocks"
import { parseMarkdown } from "@matter/blocks/parse-md"
import {
  StorageError,
  type ActorContext,
  type MatterDb,
  type MatterTransaction,
  type ProjectRecord,
  type ProjectUpdateRecord,
} from "@matter/storage"
import { PROJECT_HEALTHS, type ProjectHealth } from "@matter/vocab"
import { milestoneState, summarizeMilestoneIssues } from "./milestones.ts"
import type { ProjectProgress } from "./index.ts"

/** Clock override. */
export type UpdateClock = () => number

/** Options for update operations. */
export interface UpdateOptions {
  readonly now?: UpdateClock
}

/** Counts frozen inside one progress snapshot. */
export interface ProjectUpdateSnapshotCounts {
  readonly total: number
  readonly scope: number
  readonly completed: number
  readonly started: number
  readonly unstarted: number
  readonly excluded: number
  readonly canceled: number
  readonly duplicate: number
}

/** One milestone's frozen reading inside a snapshot. */
export interface ProjectUpdateMilestoneSnapshot {
  readonly id: string
  readonly title: string
  readonly targetDate?: string
  readonly state: "done" | "overdue" | "open"
  readonly progress: number | null
  readonly counts: ProjectUpdateSnapshotCounts
}

/** Immutable progress reading captured when an update is published. */
export interface ProjectUpdateSnapshot {
  readonly schema: 1
  readonly capturedAt: number
  readonly counts: ProjectUpdateSnapshotCounts
  readonly progress: number | null
  readonly milestones: readonly ProjectUpdateMilestoneSnapshot[]
  readonly plan: {
    readonly status: string
    readonly priority?: string
    readonly targetDate?: string
    readonly targetResolution?: string
    readonly leadId?: string
  }
}

/** Input for {@link createProjectUpdate}. */
export interface CreateProjectUpdateInput {
  readonly requestId: string
  readonly projectId: string
  readonly health: ProjectHealth
  readonly md?: string
  readonly blocks?: readonly Block[]
}

/** Input for {@link updateProjectUpdate}. */
export interface UpdateProjectUpdateInput {
  readonly updateId: string
  readonly baseRev: number
  readonly health?: ProjectHealth
  readonly md?: string
  readonly blocks?: readonly Block[]
  readonly baseContentRev?: number
}

/** Input for {@link deleteProjectUpdate}. */
export interface DeleteProjectUpdateInput {
  readonly updateId: string
  readonly baseRev: number
}

/** Idempotency scope. */
const CREATE_SCOPE = "project-update.create"

/**
 * Publish one project progress update, freezing progress in the same transaction.
 * @param db - database handle.
 * @param actor - author principal.
 * @param input - request id, project, health and optional rich body.
 * @param options - clock override.
 * @returns stored update with parsed snapshot.
 */
export function createProjectUpdate(
  db: MatterDb,
  actor: ActorContext,
  input: CreateProjectUpdateInput,
  options: UpdateOptions = {},
): ProjectUpdateRecord {
  if (input.requestId.trim() === "") throw invalid("requestId must not be blank")
  const health = requireHealth(input.health)
  if (input.md !== undefined && input.blocks !== undefined) throw invalid("project update accepts either md or blocks, not both")
  const content = resolveContent(input.md, input.blocks)
  const now = (options.now ?? Date.now)()

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as ProjectUpdateRecord
    const project = requireProject(tx, actor.workspaceId, input.projectId)
    assertWritable(project)
    const snapshot = captureSnapshot(tx, project, now)
    const sequence = tx.sequences.next("project-update")
    const id = `PUP-${String(sequence)}`
    tx.projectUpdates.insert({
      id,
      workspaceId: actor.workspaceId,
      projectId: project.id,
      authorId: actor.actorId,
      health,
      blocks: content.blocks,
      md: content.md,
      snapshot,
      createdAt: now,
    })
    const stored = tx.projectUpdates.get(id)
    if (stored === undefined) throw invalid(`project update ${id} was not stored`)
    tx.activity.append({
      entityKind: "project-update",
      entityId: id,
      event: "project-update/created",
      actorId: actor.actorId,
      at: now,
      uid: input.requestId,
      payload: { projectId: project.id, health, progress: snapshot.progress, counts: snapshot.counts },
    })
    tx.outbox.append({
      type: "project-update/created",
      entityKind: "project-update",
      entityId: id,
      rev: stored.rev,
      actorId: actor.actorId,
      at: now,
      payload: { projectId: project.id, health, progress: snapshot.progress },
    })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(stored), now)
    return stored
  })
}

/**
 * Edit health and/or body of one update under both revisions. The frozen
 * snapshot is never touched.
 * @param db - database handle.
 * @param actor - author or owner principal.
 * @param input - update id, baseRev and optional health/body plus baseContentRev.
 * @param options - clock override.
 * @returns updated update.
 */
export function updateProjectUpdate(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateProjectUpdateInput,
  options: UpdateOptions = {},
): ProjectUpdateRecord {
  const now = (options.now ?? Date.now)()
  const hasContent = input.md !== undefined || input.blocks !== undefined
  if (input.health === undefined && !hasContent) throw invalid("project update edit carries no health or body change")
  if (input.md !== undefined && input.blocks !== undefined) throw invalid("project update accepts either md or blocks, not both")
  if (hasContent && input.baseContentRev === undefined) throw invalid("editing project update body requires baseContentRev")
  const health = input.health === undefined ? undefined : requireHealth(input.health)
  const content = hasContent ? resolveContent(input.md, input.blocks) : undefined

  return db.transaction(tx => {
    const current = requireUpdate(tx, actor.workspaceId, input.updateId)
    assertAuthor(actor, current)
    assertWritable(requireProject(tx, actor.workspaceId, current.projectId))
    let updated = current
    if (health !== undefined) updated = tx.projectUpdates.updateHealth(current.id, input.baseRev, health, now, now)
    if (content !== undefined) {
      updated = tx.projectUpdates.updateContent(current.id, input.baseContentRev ?? 0, content, now, now)
    }
    tx.activity.append({
      entityKind: "project-update",
      entityId: updated.id,
      event: "project-update/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:changed:${String(updated.rev)}:${String(updated.contentRev)}`,
      payload: {
        projectId: updated.projectId,
        ...(health === undefined ? {} : { health }),
        ...(content === undefined ? {} : { contentRev: updated.contentRev }),
      },
    })
    tx.outbox.append({
      type: "project-update/changed",
      entityKind: "project-update",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { projectId: updated.projectId, ...(health === undefined ? {} : { health }) },
    })
    return updated
  })
}

/**
 * Soft-delete one update. The latest live report then becomes the health source.
 * @param db - database handle.
 * @param actor - author or owner principal.
 * @param input - update id and baseRev.
 * @param options - clock override.
 * @returns deleted row.
 */
export function deleteProjectUpdate(
  db: MatterDb,
  actor: ActorContext,
  input: DeleteProjectUpdateInput,
  options: UpdateOptions = {},
): ProjectUpdateRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireUpdate(tx, actor.workspaceId, input.updateId)
    assertAuthor(actor, current)
    assertWritable(requireProject(tx, actor.workspaceId, current.projectId))
    const deleted = tx.projectUpdates.softDelete(current.id, input.baseRev, now, now)
    tx.activity.append({
      entityKind: "project-update",
      entityId: deleted.id,
      event: "project-update/deleted",
      actorId: actor.actorId,
      at: now,
      uid: `${deleted.id}:deleted:${String(deleted.rev)}`,
      payload: { projectId: deleted.projectId },
    })
    tx.outbox.append({
      type: "project-update/deleted",
      entityKind: "project-update",
      entityId: deleted.id,
      rev: deleted.rev,
      actorId: actor.actorId,
      at: now,
      payload: { projectId: deleted.projectId },
    })
    return deleted
  })
}

/**
 * Read one live update.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param updateId - update id.
 * @returns row.
 */
export function getProjectUpdate(db: MatterDb, workspaceId: string, updateId: string): ProjectUpdateRecord {
  return db.read(tx => requireUpdate(tx, workspaceId, updateId))
}

/**
 * List one project's live updates, newest first.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - owning project.
 * @returns updates.
 */
export function listProjectUpdates(db: MatterDb, workspaceId: string, projectId: string): readonly ProjectUpdateRecord[] {
  return db.read(tx => {
    requireProject(tx, workspaceId, projectId)
    return tx.projectUpdates.list(workspaceId, projectId)
  })
}

/**
 * Latest live update, or undefined when health has never been reported.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - owning project.
 * @returns latest update or undefined.
 */
export function getLatestProjectUpdate(db: MatterDb, workspaceId: string, projectId: string): ProjectUpdateRecord | undefined {
  return db.read(tx => tx.projectUpdates.list(workspaceId, projectId)[0])
}

/**
 * Capture a deterministic progress snapshot inside the current transaction.
 * @param tx - transaction.
 * @param project - project row.
 * @param now - publication instant.
 * @returns frozen snapshot.
 */
function captureSnapshot(tx: MatterTransaction, project: ProjectRecord, now: number): ProjectUpdateSnapshot {
  const issues = tx.issues.list(project.workspaceId)
  const progress = classifyProject(issues, project.id)
  const today = new Date(now).toISOString().slice(0, 10)
  const milestones = tx.projectMilestones.list(project.workspaceId, project.id).map((milestone) => {
    const derived = summarizeMilestoneIssues(issues, milestone)
    return {
      id: milestone.id,
      title: milestone.title,
      state: milestoneState(milestone, derived, today),
      progress: derived.progress,
      counts: countsOf(derived),
      ...(milestone.targetDate === undefined ? {} : { targetDate: milestone.targetDate }),
    }
  })
  return {
    schema: 1,
    capturedAt: now,
    counts: countsOf(progress),
    progress: progress.progress,
    milestones,
    plan: {
      status: project.status,
      ...(project.priority === undefined ? {} : { priority: project.priority }),
      ...(project.targetDate === undefined ? {} : { targetDate: project.targetDate }),
      ...(project.targetResolution === undefined ? {} : { targetResolution: project.targetResolution }),
      ...(project.leadId === undefined ? {} : { leadId: project.leadId }),
    },
  }
}

/**
 * Classify live issues for one project; same rules as the project read model.
 * @param issues - workspace work items.
 * @param projectId - project id.
 * @returns progress.
 */
function classifyProject(issues: readonly { readonly projectId?: string; readonly status: string; readonly deletedAt?: number }[], projectId: string): ProjectProgress {
  let total = 0
  let completed = 0
  let started = 0
  let unstarted = 0
  let canceled = 0
  let duplicate = 0
  for (const issue of issues) {
    if (issue.projectId !== projectId || issue.deletedAt !== undefined) continue
    total += 1
    if (issue.status === "done") completed += 1
    else if (issue.status === "canceled") canceled += 1
    else if (issue.status === "duplicate") duplicate += 1
    else if (issue.status === "in_progress" || issue.status === "in_review") started += 1
    else unstarted += 1
  }
  const scope = completed + started + unstarted
  return {
    total, scope, completed, started, unstarted,
    excluded: canceled + duplicate, canceled, duplicate,
    progress: scope > 0 ? completed / scope : null,
  }
}

/**
 * Strip ratio from progress to snapshot counts.
 * @param progress - derived progress.
 * @returns counts.
 */
function countsOf(progress: ProjectProgress): ProjectUpdateSnapshotCounts {
  return {
    total: progress.total,
    scope: progress.scope,
    completed: progress.completed,
    started: progress.started,
    unstarted: progress.unstarted,
    excluded: progress.excluded,
    canceled: progress.canceled,
    duplicate: progress.duplicate,
  }
}

/**
 * Resolve Markdown/blocks into stored content.
 * @param md - Markdown channel.
 * @param blocks - block channel.
 * @returns canonical content; empty body becomes no blocks and empty Markdown.
 */
function resolveContent(md: string | undefined, blocks: readonly Block[] | undefined): { md: string; blocks: readonly Block[] } {
  if (blocks !== undefined) return { md: exportMarkdown(blocks), blocks }
  if (md === undefined) return { md: "", blocks: [] }
  const parsed = parseMarkdown(md)
  return { md: exportMarkdown(parsed), blocks: parsed }
}

/**
 * Validate health enum.
 * @param value - candidate.
 * @returns health.
 */
function requireHealth(value: string): ProjectHealth {
  const match = PROJECT_HEALTHS.find(candidate => candidate === value)
  if (match === undefined) throw invalid(`unknown project health ${JSON.stringify(value)}; expected ${PROJECT_HEALTHS.join(", ")}`)
  return match
}

/**
 * Load a workspace project.
 * @param tx - transaction.
 * @param workspaceId - workspace.
 * @param projectId - project id.
 * @returns project.
 */
function requireProject(tx: MatterTransaction, workspaceId: string, projectId: string): ProjectRecord {
  const project = tx.projects.get(projectId)
  if (project === undefined || project.workspaceId !== workspaceId) throw new StorageError("storage/not-found", `no project ${projectId}`)
  return project
}

/**
 * Load a live update.
 * @param tx - transaction.
 * @param workspaceId - workspace.
 * @param updateId - update id.
 * @returns row.
 */
function requireUpdate(tx: MatterTransaction, workspaceId: string, updateId: string): ProjectUpdateRecord {
  const update = tx.projectUpdates.get(updateId)
  if (update === undefined || update.workspaceId !== workspaceId || update.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no project update ${updateId}`, { cause: { updateId } })
  }
  return update
}

/**
 * Reject writes to archived projects.
 * @param project - project row.
 */
function assertWritable(project: ProjectRecord): void {
  if (project.archivedAt !== undefined || project.status === "archived") {
    throw invalid(`project ${project.id} is archived; updates are read-only`)
  }
}

/**
 * Default edit/delete policy: the author, or the deployment owner, may change a report.
 * @param actor - acting principal.
 * @param update - stored report.
 */
function assertAuthor(actor: ActorContext, update: ProjectUpdateRecord): void {
  if (actor.kind !== "owner" && actor.actorId !== update.authorId) {
    throw invalid(`project update ${update.id} can only be changed by its author`)
  }
}

/**
 * Build one invalid-request failure.
 * @param message - detail.
 * @returns failure.
 */
function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}
