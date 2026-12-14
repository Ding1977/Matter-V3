/**
 * Project domain.
 *
 * A project owns a readable `PRJ-<n>` id, a per-workspace key, and a status the
 * product treats as lifecycle rather than deletion. Every write runs in one
 * transaction that also appends the audit row, the outbox row, and the search
 * entry, so a reader can never observe a project without its history.
 *
 * @module @matter/project
 */

import {
  StorageError,
  type ActorContext,
  type MatterDb,
  type ProjectPatch,
  type ProjectRecord,
} from "@matter/storage"
import { ISSUE_PRIORITIES, PROJECT_STATUSES, type IssuePriority, type ProjectStatus } from "@matter/vocab"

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
  /** Priority, when set. */
  readonly priority?: IssuePriority
  /** Lead member id, when assigned. */
  readonly leadId?: string
  /** Linked DSH workspace directory, when any. */
  readonly dshWorkspaceId?: string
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
    readonly priority?: IssuePriority | null
    readonly leadId?: string | null
    readonly dshWorkspaceId?: string | null
    readonly props?: unknown
  }
}

/** Longest accepted project title. */
const MAX_TITLE = 200

/** Idempotency scope for project creation. */
const CREATE_SCOPE = "project.create"

/**
 * Create a project.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - request id, title, and optional fields.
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
  const now = (options.now ?? Date.now)()
  requireRequestId(input.requestId)

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return { project: parseProject(cached), replayed: true }

    const sequence = tx.sequences.next("project")
    const id = `PRJ-${String(sequence)}`
    const key = input.key === undefined ? deriveKey(title, sequence, tx.projects.list(actor.workspaceId)) : requireKey(input.key)
    assertKeyFree(tx.projects.list(actor.workspaceId), key)

    tx.projects.insert({
      id,
      workspaceId: actor.workspaceId,
      key,
      title,
      status: "planned",
      createdAt: now,
      ...(priority === undefined ? {} : { priority }),
      ...(input.leadId === undefined ? {} : { leadId: input.leadId }),
      ...(input.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.dshWorkspaceId }),
      ...(input.props === undefined ? {} : { props: input.props }),
    })
    const project = requireStored(tx.projects.get(id), id)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/created",
      actorId: actor.actorId,
      at: project.createdAt,
      uid: input.requestId,
      payload: { title: project.title, key: project.key, status: project.status },
    })
    tx.outbox.append({
      type: "project/created",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title: project.title, key: project.key },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: "" })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(project), now)
    return { project, replayed: false }
  })
}

/**
 * Update a project under a revision check.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - project id, revision, and patch.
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
    const patch = normalizePatch(input.patch)
    const project = tx.projects.update(input.projectId, input.baseRev, patch, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:changed:${String(project.rev)}`,
      payload: { fields: fieldDiff(current, project) },
    })
    tx.outbox.append({
      type: "project/changed",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { fields: fieldDiff(current, project) },
    })
    tx.search.upsert({ entityKind: "project", entityId: project.id, title: project.title, body: "" })
    return project
  })
}

/**
 * Archive a project by its lifecycle status; the row stays readable.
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
    if (current.status === "archived") {
      throw new StorageError("storage/invalid-request", `project ${current.id} is already archived`)
    }
    const project = tx.projects.update(input.projectId, input.baseRev, { status: "archived" }, now)
    tx.activity.append({
      entityKind: "project",
      entityId: project.id,
      event: "project/archived",
      actorId: actor.actorId,
      at: now,
      uid: `${project.id}:archived:${String(project.rev)}`,
      payload: { from: current.status, to: project.status },
    })
    tx.outbox.append({
      type: "project/archived",
      entityKind: "project",
      entityId: project.id,
      rev: project.rev,
      actorId: actor.actorId,
      at: now,
      payload: { from: current.status, to: project.status },
    })
    tx.search.remove("project", project.id)
    return project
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
 * @param options - include soft-deleted rows.
 * @returns projects.
 */
export function listProjects(
  db: MatterDb,
  workspaceId: string,
  options: { readonly includeDeleted?: boolean } = {},
): readonly ProjectRecord[] {
  return db.read(tx => tx.projects.list(workspaceId, options))
}

/**
 * Validate and trim a title.
 * @param raw - caller title.
 * @returns the trimmed title.
 */
function requireTitle(raw: string): string {
  const title = raw.trim()
  if (title === "") throw new StorageError("storage/invalid-request", "project title must not be blank")
  if (title.length > MAX_TITLE) {
    throw new StorageError("storage/invalid-request", `project title exceeds ${String(MAX_TITLE)} characters`)
  }
  return title
}

/**
 * Validate a request id.
 * @param requestId - caller id.
 */
function requireRequestId(requestId: string): void {
  if (requestId.trim() === "") throw new StorageError("storage/invalid-request", "requestId must not be blank")
}

/**
 * Validate priority membership.
 * @param priority - caller priority.
 * @returns the priority.
 */
function requirePriority(priority: string): IssuePriority {
  const match = ISSUE_PRIORITIES.find(candidate => candidate === priority)
  if (match === undefined) {
    throw new StorageError("storage/invalid-request", `unknown priority ${JSON.stringify(priority)}; expected ${ISSUE_PRIORITIES.join(", ")}`)
  }
  return match
}

/**
 * Validate an explicit key.
 * @param raw - caller key.
 * @returns the normalized key.
 */
function requireKey(raw: string): string {
  const key = raw.trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9-]{1,15}$/.test(key)) {
    throw new StorageError("storage/invalid-request", `project key ${JSON.stringify(raw)} must match [A-Z][A-Z0-9-]{1,15}`)
  }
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
    throw new StorageError("storage/invalid-request", `project key ${key} is already used in this workspace`)
  }
}

/**
 * Normalize a patch, validating each present field.
 * @param patch - caller patch.
 * @returns the storage patch.
 */
function normalizePatch(patch: UpdateProjectInput["patch"]): ProjectPatch {
  const storagePatch: ProjectPatch = {
    ...(patch.title === undefined ? {} : { title: requireTitle(patch.title) }),
    ...(patch.priority === undefined
      ? {}
      : patch.priority === null
        ? { priority: null }
        : { priority: requirePriority(patch.priority) }),
    ...(patch.leadId === undefined ? {} : { leadId: patch.leadId }),
    ...(patch.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: patch.dshWorkspaceId }),
    ...(patch.props === undefined ? {} : { props: patch.props }),
  }
  if (Object.keys(storagePatch).length === 0) {
    throw new StorageError("storage/invalid-request", "project update carries no fields")
  }
  return storagePatch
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
 * @returns changed fields with their values before and after.
 */
function fieldDiff(before: ProjectRecord, after: ProjectRecord): Record<string, { from: unknown; to: unknown }> {
  const diff: Record<string, { from: unknown; to: unknown }> = {}
  const keys: (keyof ProjectRecord)[] = ["title", "status", "priority", "leadId", "dshWorkspaceId"]
  for (const key of keys) {
    if (before[key] !== after[key]) diff[key] = { from: before[key], to: after[key] }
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
 * Validate that a status is one this domain accepts.
 * @param status - candidate status.
 * @returns the status.
 */
export function requireStatus(status: string): ProjectStatus {
  const match = PROJECT_STATUSES.find(candidate => candidate === status)
  if (match === undefined) {
    throw new StorageError("storage/invalid-request", `unknown project status ${JSON.stringify(status)}`)
  }
  return match
}
