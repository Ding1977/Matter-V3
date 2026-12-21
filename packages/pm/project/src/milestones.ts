/**
 * Project milestones: project-owned checkpoints with an optional day-precision
 * target. A milestone carries its own description body and revisions; progress
 * and done/overdue state are derived from work items and never stored.
 *
 * @module @matter/project/milestones
 */

import { exportMarkdown, type Block } from "@matter/blocks"
import { parseMarkdown } from "@matter/blocks/parse-md"
import { StorageError, type ActorContext, type MatterDb, type ProjectMilestoneRecord, type ProjectRecord } from "@matter/storage"
import type { ProjectProgress } from "./index.ts"

/** Clock override. */
export type MilestoneClock = () => number

/** Options for milestone operations. */
export interface MilestoneOptions {
  /** Clock override, mainly for tests. */
  readonly now?: MilestoneClock
}

/** Input for {@link createProjectMilestone}. */
export interface CreateProjectMilestoneInput {
  /** Idempotent request id. */
  readonly requestId: string
  /** Owning project. */
  readonly projectId: string
  /** Required unique title inside the project. */
  readonly title: string
  /** Optional target civil date `YYYY-MM-DD` (day precision). */
  readonly targetDate?: string
  /** Optional explicit sort key. */
  readonly sortKey?: string
  /** Optional initial Markdown description. */
  readonly md?: string
  /** Optional initial block tree truth (mutually exclusive with `md`). */
  readonly blocks?: readonly Block[]
}

/** Input for {@link updateProjectMilestone}. */
export interface UpdateProjectMilestoneInput {
  readonly milestoneId: string
  readonly baseRev: number
  readonly patch: {
    readonly title?: string
    readonly targetDate?: string | null
  }
}

/** One body channel write. */
export type MilestoneContentChannel =
  | { readonly md: string; readonly blocks?: undefined }
  | { readonly blocks: readonly Block[]; readonly md?: undefined }

/** Input for {@link updateProjectMilestoneContent}. */
export interface UpdateProjectMilestoneContentInput {
  readonly milestoneId: string
  readonly baseContentRev: number
  readonly channel: MilestoneContentChannel
}

/** Input for {@link deleteProjectMilestone}. */
export interface DeleteProjectMilestoneInput {
  readonly milestoneId: string
  readonly baseRev: number
}

/** Input for {@link reorderProjectMilestones}. */
export interface ReorderProjectMilestonesInput {
  readonly projectId: string
  /** Complete list of live milestone ids in the desired order. */
  readonly ids: readonly string[]
}

/** Derived milestone state; storage never persists it. */
export type MilestoneState = "done" | "overdue" | "next" | "open"

/** Longest milestone title. */
const MAX_TITLE = 255
/** Largest caller-supplied order key, leaving headroom for automatic appends. */
const MAX_SORT_KEY = 9_999_998_000
/** Highest ten-digit key produced by the zero-padded order format. */
const SORT_KEY_CEILING = 9_999_999_999
/** Idempotency scope. */
const CREATE_SCOPE = "project-milestone.create"

/**
 * Create one project milestone.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - request id, project, title and optional fields.
 * @param options - clock override.
 * @returns stored milestone.
 */
export function createProjectMilestone(
  db: MatterDb,
  actor: ActorContext,
  input: CreateProjectMilestoneInput,
  options: MilestoneOptions = {},
): ProjectMilestoneRecord {
  if (input.requestId.trim() === "") throw invalid("requestId must not be blank")
  const title = requireTitle(input.title)
  const targetDate = input.targetDate === undefined ? undefined : requireCivilDate(input.targetDate)
  if (input.md !== undefined && input.blocks !== undefined) throw invalid("milestone content accepts either md or blocks, not both")
  const content = input.blocks !== undefined
    ? { blocks: input.blocks, md: exportMarkdown(input.blocks) }
    : input.md !== undefined
      ? { blocks: parseMarkdown(input.md), md: input.md }
      : { blocks: [] as readonly Block[], md: "" }
  const now = (options.now ?? Date.now)()

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as ProjectMilestoneRecord
    const project = requireProject(tx, actor.workspaceId, input.projectId)
    assertWritable(project)
    const existing = tx.projectMilestones.list(actor.workspaceId, project.id)
    assertTitleFree(existing, title)
    const nextSort = input.sortKey === undefined
      ? nextSortKey(existing.at(-1)?.sortKey)
      : requireSortKey(input.sortKey)
    const sequence = tx.sequences.next("milestone")
    const id = `MIL-${String(sequence)}`
    tx.projectMilestones.insert({
      id,
      workspaceId: actor.workspaceId,
      projectId: project.id,
      title,
      blocks: content.blocks,
      md: content.md,
      sortKey: nextSort,
      createdBy: actor.actorId,
      createdAt: now,
      ...(targetDate === undefined ? {} : { targetDate }),
    })
    const stored = tx.projectMilestones.get(id)
    if (stored === undefined) throw invalid(`milestone ${id} was not stored`)
    tx.activity.append({
      entityKind: "project-milestone",
      entityId: id,
      event: "project-milestone/created",
      actorId: actor.actorId,
      at: now,
      uid: input.requestId,
      payload: { projectId: project.id, title, ...(targetDate === undefined ? {} : { targetDate }) },
    })
    tx.outbox.append({
      type: "project-milestone/created",
      entityKind: "project-milestone",
      entityId: id,
      rev: stored.rev,
      actorId: actor.actorId,
      at: now,
      payload: { projectId: project.id, title },
    })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(stored), now)
    return stored
  })
}

/**
 * Update milestone title or target date under `baseRev`.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - milestone id, baseRev and patch.
 * @param options - clock override.
 * @returns updated milestone.
 */
export function updateProjectMilestone(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateProjectMilestoneInput,
  options: MilestoneOptions = {},
): ProjectMilestoneRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireMilestone(tx, actor.workspaceId, input.milestoneId)
    const project = requireProject(tx, actor.workspaceId, current.projectId)
    assertWritable(project)
    const patch: { title?: string; targetDate?: string | null } = {}
    if (input.patch.title !== undefined) {
      const title = requireTitle(input.patch.title)
      if (title !== current.title) {
        assertTitleFree(tx.projectMilestones.list(actor.workspaceId, current.projectId).filter(entry => entry.id !== current.id), title)
        patch.title = title
      }
    }
    if (input.patch.targetDate !== undefined) {
      patch.targetDate = input.patch.targetDate === null ? null : requireCivilDate(input.patch.targetDate)
    }
    if (Object.keys(patch).length === 0) throw invalid("milestone update carries no fields")
    const updated = tx.projectMilestones.update(current.id, input.baseRev, patch, now)
    tx.activity.append({
      entityKind: "project-milestone",
      entityId: updated.id,
      event: "project-milestone/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:changed:${String(updated.rev)}`,
      payload: { fields: patch },
    })
    tx.outbox.append({
      type: "project-milestone/changed",
      entityKind: "project-milestone",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { fields: patch, projectId: updated.projectId },
    })
    return updated
  })
}

/**
 * Replace milestone description content under `baseContentRev`.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - milestone id, baseContentRev and one channel.
 * @param options - clock override.
 * @returns updated milestone.
 */
export function updateProjectMilestoneContent(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateProjectMilestoneContentInput,
  options: MilestoneOptions = {},
): ProjectMilestoneRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireMilestone(tx, actor.workspaceId, input.milestoneId)
    const project = requireProject(tx, actor.workspaceId, current.projectId)
    assertWritable(project)
    const channel = input.channel
    let md: string
    let blocks: readonly Block[]
    if (channel.blocks !== undefined) {
      blocks = channel.blocks
      md = exportMarkdown(blocks)
    } else {
      md = channel.md
      blocks = parseMarkdown(md)
    }
    const updated = tx.projectMilestones.updateContent(current.id, input.baseContentRev, { md, blocks }, now)
    tx.activity.append({
      entityKind: "project-milestone",
      entityId: updated.id,
      event: "project-milestone/content-updated",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:content:${String(updated.contentRev)}`,
      payload: { contentRev: updated.contentRev, projectId: updated.projectId },
    })
    tx.outbox.append({
      type: "project-milestone/changed",
      entityKind: "project-milestone",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { contentRev: updated.contentRev, projectId: updated.projectId },
    })
    return updated
  })
}

/**
 * Delete a milestone, clearing its reference from every linked live work item.
 * The row is soft-deleted; affected work items bump their own metadata rev and
 * receive per-item audit entries while one batch outbox row carries all ids.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - milestone id and baseRev.
 * @param options - clock override.
 * @returns the deleted milestone.
 */
export function deleteProjectMilestone(
  db: MatterDb,
  actor: ActorContext,
  input: DeleteProjectMilestoneInput,
  options: MilestoneOptions = {},
): ProjectMilestoneRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireMilestone(tx, actor.workspaceId, input.milestoneId)
    const project = requireProject(tx, actor.workspaceId, current.projectId)
    assertWritable(project)
    if (current.rev !== input.baseRev) {
      throw new StorageError("storage/conflict", `milestone ${current.id} is at rev ${String(current.rev)}, not ${String(input.baseRev)}`, {
        cause: { id: current.id, rev: current.rev, baseRev: input.baseRev },
      })
    }
    const affected = tx.issues.list(actor.workspaceId).filter(issue => issue.projectId === current.projectId && issue.milestoneId === current.id)
    for (const issue of affected) {
      const updated = tx.issues.update(issue.id, issue.rev, { milestoneId: null }, now)
      tx.activity.append({
        entityKind: "issue",
        entityId: issue.id,
        event: "issue/changed",
        actorId: actor.actorId,
        at: now,
        uid: `${issue.id}:changed:${String(updated.rev)}`,
        payload: { fields: { milestoneId: { from: current.id, to: null } } },
      })
    }
    const deleted = tx.projectMilestones.softDelete(current.id, input.baseRev, now, now)
    const removedIssueIds = affected.map(issue => issue.id)
    tx.activity.append({
      entityKind: "project-milestone",
      entityId: current.id,
      event: "project-milestone/deleted",
      actorId: actor.actorId,
      at: now,
      uid: `${current.id}:deleted:${String(deleted.rev)}`,
      payload: { projectId: current.projectId, title: current.title, removedIssueIds },
    })
    tx.outbox.append({
      type: "project-milestone/deleted",
      entityKind: "project-milestone",
      entityId: current.id,
      rev: deleted.rev,
      actorId: actor.actorId,
      at: now,
      ids: removedIssueIds,
      payload: { projectId: current.projectId, title: current.title, removedIssueIds },
    })
    return deleted
  })
}

/**
 * Rewrite the order of all live milestones in one project.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - project id and complete id order.
 * @param options - clock override.
 * @returns reordered live milestones.
 */
export function reorderProjectMilestones(
  db: MatterDb,
  actor: ActorContext,
  input: ReorderProjectMilestonesInput,
  options: MilestoneOptions = {},
): readonly ProjectMilestoneRecord[] {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const project = requireProject(tx, actor.workspaceId, input.projectId)
    assertWritable(project)
    const live = tx.projectMilestones.list(actor.workspaceId, project.id)
    const unique = new Set(input.ids)
    if (unique.size !== input.ids.length || input.ids.length !== live.length || input.ids.some(id => !live.some(entry => entry.id === id))) {
      throw invalid("milestone reorder must list every live milestone in the project exactly once")
    }
    if (live.length === 0) return live
    tx.projectMilestones.reorder(project.id, input.ids, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project-milestone/reordered",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:milestones:${String(now)}`,
      payload: { ids: [...input.ids] },
    })
    tx.outbox.append({
      type: "project-milestone/reordered",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      ids: [...input.ids],
      payload: { ids: [...input.ids] },
    })
    return tx.projectMilestones.list(actor.workspaceId, project.id)
  })
}

/**
 * Read one live milestone.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param milestoneId - milestone id.
 * @returns the milestone.
 */
export function getProjectMilestone(db: MatterDb, workspaceId: string, milestoneId: string): ProjectMilestoneRecord {
  return db.read(tx => requireMilestone(tx, workspaceId, milestoneId))
}

/**
 * List live milestones of one project in manual order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param projectId - owning project.
 * @returns milestones.
 */
export function listProjectMilestones(db: MatterDb, workspaceId: string, projectId: string): readonly ProjectMilestoneRecord[] {
  return db.read(tx => {
    requireProject(tx, workspaceId, projectId)
    return tx.projectMilestones.list(workspaceId, projectId)
  })
}

/**
 * Derive progress for work items linked to one milestone.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param milestone - stored milestone.
 * @returns counts and nullable ratio.
 */
export function getProjectMilestoneProgress(db: MatterDb, workspaceId: string, milestone: ProjectMilestoneRecord): ProjectProgress {
  return db.read(tx => summarizeMilestoneIssues(tx.issues.list(workspaceId), milestone))
}

/**
 * Pure milestone progress aggregation.
 * @param issues - workspace work items.
 * @param milestone - target milestone.
 * @returns counts and nullable ratio.
 */
export function summarizeMilestoneIssues(
  issues: readonly { readonly projectId?: string; readonly milestoneId?: string; readonly status: string; readonly deletedAt?: number }[],
  milestone: Pick<ProjectMilestoneRecord, "id" | "projectId">,
): ProjectProgress {
  const linked = issues.filter(issue => issue.projectId === milestone.projectId && issue.milestoneId === milestone.id)
  let completed = 0
  let started = 0
  let unstarted = 0
  let canceled = 0
  let duplicate = 0
  let total = 0
  for (const issue of linked) {
    if (issue.deletedAt !== undefined || issue.projectId !== milestone.projectId) continue
    total += 1
    if (issue.status === "done") completed += 1
    else if (issue.status === "canceled") canceled += 1
    else if (issue.status === "duplicate") duplicate += 1
    else if (issue.status === "in_progress" || issue.status === "in_review") started += 1
    else unstarted += 1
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
 * Derive done / overdue / next / open without persisting a milestone status.
 * `next` marks the single open milestone that is the project's current focus
 * (the first open one in manual order), passed by the caller after it finds it.
 * @param milestone - stored milestone.
 * @param progress - current derived progress.
 * @param today - current civil date `YYYY-MM-DD`.
 * @param isFocus - whether this milestone is the first open milestone of its project.
 * @returns derived state.
 */
export function milestoneState(
  milestone: Pick<ProjectMilestoneRecord, "targetDate">,
  progress: ProjectProgress,
  today: string,
  isFocus = false,
): MilestoneState {
  if (progress.scope > 0 && progress.completed === progress.scope) return "done"
  if (milestone.targetDate !== undefined && milestone.targetDate < today) return "overdue"
  return isFocus ? "next" : "open"
}

/**
 * Load and scope-check a project.
 * @param tx - transaction.
 * @param workspaceId - owning workspace.
 * @param projectId - project id.
 * @returns project row.
 */
function requireProject(tx: { readonly projects: { get(id: string): ProjectRecord | undefined } }, workspaceId: string, projectId: string): ProjectRecord {
  const project = tx.projects.get(projectId)
  if (project === undefined || project.workspaceId !== workspaceId) {
    throw new StorageError("storage/not-found", `no project ${projectId}`)
  }
  return project
}

/**
 * Load a live milestone in the workspace.
 * @param tx - transaction.
 * @param workspaceId - workspace.
 * @param milestoneId - id.
 * @returns row.
 */
function requireMilestone(
  tx: { readonly projectMilestones: { get(id: string): ProjectMilestoneRecord | undefined } },
  workspaceId: string,
  milestoneId: string,
): ProjectMilestoneRecord {
  const milestone = tx.projectMilestones.get(milestoneId)
  if (milestone === undefined || milestone.workspaceId !== workspaceId || milestone.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no milestone ${milestoneId}`, { cause: { milestoneId } })
  }
  return milestone
}

/**
 * Refuse writes against an archived project.
 * @param project - project row.
 */
function assertWritable(project: ProjectRecord): void {
  if (project.deletedAt !== undefined) {
    throw new StorageError("storage/invalid-request", `project ${project.id} is trashed; milestones are read-only`, {
      cause: { reason: "project/trashed", projectId: project.id },
    })
  }
  if (project.archivedAt !== undefined || project.status === "archived") {
    throw invalid(`project ${project.id} is archived; milestones are read-only`)
  }
}

/**
 * Validate title.
 * @param raw - title.
 * @returns trimmed title.
 */
function requireTitle(raw: string): string {
  const title = raw.trim()
  if (title === "") throw invalid("milestone title must not be blank")
  if (title.length > MAX_TITLE) throw invalid(`milestone title exceeds ${String(MAX_TITLE)} characters`)
  return title
}

/**
 * Reject duplicate title among live siblings.
 * @param siblings - live milestones.
 * @param title - candidate.
 */
function assertTitleFree(siblings: readonly ProjectMilestoneRecord[], title: string): void {
  if (siblings.some(entry => entry.title === title)) throw invalid(`milestone title ${JSON.stringify(title)} is already used in this project`)
}

/**
 * Derive the next automatic ten-digit key after the current tail.
 * @param last - current tail key, if any.
 * @returns zero-padded key strictly after the tail.
 */
function nextSortKey(last: string | undefined): string {
  const current = last === undefined ? 0 : Number(last)
  if (!Number.isSafeInteger(current) || current < 0) throw invalid(`milestone sort key ${JSON.stringify(last)} is not numeric`)
  const next = current + 1000
  if (next > SORT_KEY_CEILING) throw invalid("milestone order key space is exhausted")
  return String(next).padStart(10, "0")
}

/**
 * Validate and canonicalize an explicit order key. Keys are non-negative
 * decimal integers so automatic ten-digit appends always sort after them.
 * @param raw - caller-supplied order key.
 * @returns canonical ten-digit key.
 */
function requireSortKey(raw: string): string {
  const value = raw.trim()
  if (!/^\d{1,10}$/.test(value)) throw invalid("milestone sortKey must be a non-negative decimal integer with at most 10 digits")
  const numeric = Number(value)
  if (!Number.isSafeInteger(numeric) || numeric > MAX_SORT_KEY) {
    throw invalid(`milestone sortKey must be between 0 and ${String(MAX_SORT_KEY)}`)
  }
  return String(numeric).padStart(10, "0")
}

/**
 * Validate one civil day.
 * @param raw - `YYYY-MM-DD`.
 * @returns canonical date.
 */
function requireCivilDate(raw: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (match === null) throw invalid(`date ${JSON.stringify(raw)} must use YYYY-MM-DD`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (year < 1 || probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw invalid(`date ${JSON.stringify(raw)} is not a real civil date`)
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

/**
 * Build one invalid-request failure.
 * @param message - message.
 * @returns failure.
 */
function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}
