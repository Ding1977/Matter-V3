/**
 * Storage ports: the transaction handle, the repository contracts P3.1 owns,
 * and the database handle a host mounts.
 *
 * A business package never sees SQL. It receives a {@link MatterTransaction},
 * calls the named repositories on it, and lets the provider own statements,
 * indexes, and statements preparation. Everything a caller can observe is
 * declared here so the provider has one contract to satisfy.
 *
 * @module @matter/storage/types
 */

/** Who is performing the write. Comes from the principal, never from client input. */
export interface ActorContext {
  /** Principal family; `owner` is the deployment owner, `member` is a workspace member. */
  readonly kind: "owner" | "member" | "service"
  /** Stable actor id: the member id, or `owner` for the deployment owner. */
  readonly actorId: string
  /** Workspace the write belongs to. */
  readonly workspaceId: string
}

/** One appended audit entry. */
export interface ActivityInput {
  /** Entity family, for example `issue` or `document`. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Event name, for example `issue/created`. */
  readonly event: string
  /** Actor id taken from `ActorContext`. */
  readonly actorId: string
  /** Event time in epoch milliseconds. */
  readonly at: number
  /** Deduplication token; the same `uid` is stored once. */
  readonly uid: string
  /** Event detail; must stay smaller than the record it describes. */
  readonly payload?: unknown
}

/** One stored audit row. */
export interface ActivityRow extends ActivityInput {
  /** Monotonic sequence; never reused. */
  readonly seq: number
}

/** One pending integration event, written in the same transaction as the domain write. */
export interface OutboxInput {
  /** Event type, for example `issue/changed`. */
  readonly type: string
  /** Primary entity family the event is about. */
  readonly entityKind: string
  /** Primary entity id the event is about. */
  readonly entityId: string
  /** Revision the event describes, when the entity has one. */
  readonly rev?: number
  /** Actor id taken from `ActorContext`. */
  readonly actorId: string
  /** Event time in epoch milliseconds. */
  readonly at: number
  /** Event detail for subscribers; never a full record or a transcript. */
  readonly payload?: unknown
  /** Entities changed in the same transaction when the event covers a batch. */
  readonly ids?: readonly string[]
}

/** One stored outbox row. */
export interface OutboxRow extends OutboxInput {
  /** Monotonic sequence; the distributor cursor advances over it. */
  readonly seq: number
}

/** Atomic id allocation for readable entity ids (`PRJ-1`, `ISS-7`, `DOC-12`). */
export interface SequenceStore {
  /**
   * Allocate the next number for one entity family.
   * @param entityKind - family name, for example `issue`.
   * @returns the allocated number, starting at 1.
   */
  next(entityKind: string): number
}

/** Idempotency record for retried creates and block operations. */
export interface IdempotencyStore {
  /**
   * Read a stored result.
   * @param scope - operation family, for example `issue.create` or a document id.
   * @param requestId - client-supplied request id.
   * @returns the stored result JSON, or `undefined` when absent or expired.
   */
  get(scope: string, requestId: string): string | undefined
  /**
   * Store a result for later retries.
   * @param scope - operation family.
   * @param requestId - client-supplied request id.
   * @param resultJson - serialized first result.
   * @param now - current time in epoch milliseconds.
   */
  put(scope: string, requestId: string, resultJson: string, now: number): void
  /**
   * Drop records whose retention window passed.
   * @param now - current time in epoch milliseconds.
   * @returns how many rows were removed.
   */
  prune(now: number): number
}

/** Append-only audit stream. */
export interface ActivityStore {
  /**
   * Append one audit entry.
   * @param input - entry fields.
   * @returns the stored row with its sequence.
   */
  append(input: ActivityInput): ActivityRow
  /**
   * Read one entity's history in ascending sequence order.
   * @param entityKind - entity family.
   * @param entityId - entity id inside that family.
   * @param limit - maximum rows; defaults to 100.
   * @returns ascending rows.
   */
  list(entityKind: string, entityId: string, limit?: number): readonly ActivityRow[]
}

/** Transactional outbox read by the P5 distributor. */
export interface OutboxStore {
  /**
   * Append one event row.
   * @param input - event fields.
   * @returns the stored row with its sequence.
   */
  append(input: OutboxInput): OutboxRow
  /**
   * Read events after a cursor.
   * @param seq - last consumed sequence; `0` reads from the beginning.
   * @param limit - maximum rows; defaults to 100.
   * @returns ascending rows.
   */
  since(seq: number, limit?: number): readonly OutboxRow[]
  /** Highest written sequence, or `0` for an empty outbox. */
  head(): number
}

/** One document indexed for full-text search. */
export interface SearchDocument {
  /** Entity family, for example `issue`. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Title text; indexed with higher weight than the body. */
  readonly title: string
  /** Markdown body or cached repository Markdown. */
  readonly body: string
}

/** One search result. */
export interface SearchHit {
  /** Entity family. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Matched title. */
  readonly title: string
  /** Around-match text excerpt. */
  readonly excerpt: string
}

/** Search over indexed titles and bodies, tolerant of Chinese substrings. */
export interface SearchStore {
  /**
   * Insert or replace one document's index entry.
   * @param document - entity identity and text.
   */
  upsert(document: SearchDocument): void
  /**
   * Remove one entity's index entry.
   * @param entityKind - entity family.
   * @param entityId - entity id inside that family.
   */
  remove(entityKind: string, entityId: string): void
  /**
   * Search titles and bodies.
   * @param query - user text; one- and two-character queries fall back to a substring scan.
   * @param options - optional entity-family filter and row limit.
   * @returns ranked hits, best first.
   */
  search(query: string, options?: { readonly entityKind?: string; readonly limit?: number }): readonly SearchHit[]
}

/** The repository set one transaction can reach. */
export interface MatterTransaction {
  /** Id allocation. */
  readonly sequences: SequenceStore
  /** Retry de-duplication. */
  readonly idempotency: IdempotencyStore
  /** Audit stream. */
  readonly activity: ActivityStore
  /** Pending integration events. */
  readonly outbox: OutboxStore
  /** Full-text index over titles and bodies. */
  readonly search: SearchStore
  /** Projects. */
  readonly projects: ProjectStore
  /** Documents. */
  readonly documents: DocumentStore
  /** Work items. */
  readonly issues: IssueStore
  /** Work item to document links. */
  readonly links: DocumentLinkStore
}

/** One project row. */
export interface ProjectRecord {
  /** Project id, `PRJ-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Short human key, unique per workspace among live projects. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Lifecycle status. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Member id of the project lead, when assigned. */
  readonly leadId?: string
  /** DSH workspace directory this project groups, when linked. */
  readonly dshWorkspaceId?: string
  /** Optimistic-lock revision, starting at 1. */
  readonly rev: number
  /** Fields without a column. */
  readonly props?: unknown
  /** Soft-delete instant, when trashed. */
  readonly deletedAt?: number
  /** Creation instant in epoch milliseconds. */
  readonly createdAt: number
  /** Last write instant in epoch milliseconds. */
  readonly updatedAt: number
}

/** Fields accepted when creating a project. */
export interface ProjectInsert {
  /** Project id allocated by the caller from the sequence store. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Short human key. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Lifecycle status. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Project lead member id, when assigned. */
  readonly leadId?: string
  /** Linked DSH workspace directory, when any. */
  readonly dshWorkspaceId?: string
  /** Fields without a column. */
  readonly props?: unknown
  /** Creation instant. */
  readonly createdAt: number
}

/** Mutable fields on a project. */
export interface ProjectPatch {
  /** New title. */
  readonly title?: string
  /** New status. */
  readonly status?: string
  /** New priority; `null` clears it. */
  readonly priority?: string | null
  /** New lead; `null` clears it. */
  readonly leadId?: string | null
  /** New linked DSH workspace; `null` clears it. */
  readonly dshWorkspaceId?: string | null
  /** Replacement extension fields. */
  readonly props?: unknown
}

/** Project persistence. */
export interface ProjectStore {
  /**
   * Insert one project row.
   * @param record - row fields.
   */
  insert(record: ProjectInsert): void
  /**
   * Read one project, soft-deleted included.
   * @param id - project id.
   * @returns the row, or `undefined`.
   */
  get(id: string): ProjectRecord | undefined
  /**
   * List a workspace's projects in creation order.
   * @param workspaceId - owning workspace.
   * @param options - include soft-deleted rows.
   * @returns rows.
   */
  list(workspaceId: string, options?: { readonly includeDeleted?: boolean }): readonly ProjectRecord[]
  /**
   * Apply a patch under a revision check.
   * @param id - project id.
   * @param baseRev - revision the caller read.
   * @param patch - fields to change; omitted fields keep their value.
   * @param updatedAt - write instant.
   * @returns the updated row.
   * @throws StorageError `storage/conflict` or `storage/not-found`.
   */
  update(id: string, baseRev: number, patch: ProjectPatch, updatedAt: number): ProjectRecord
}


/** One document tree node. */
export interface DocumentRecord {
  /** Document id, `DOC-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Project the document belongs to, when scoped to one. */
  readonly projectId?: string
  /** Parent node id; absent for a root node. */
  readonly parentId?: string
  /** `folder` groups children; `doc` carries content. */
  readonly kind: string
  /** Where the content truth lives. */
  readonly source: string
  /** Repository identity for `source = repo`. */
  readonly repoId?: string
  /** Path inside that repository. */
  readonly repoPath?: string
  /** Repository revision the cached Markdown was read at. */
  readonly repoRef?: string
  /** Document tier for a repository-mapped document. */
  readonly docTier?: string
  /** Agent Note lifecycle for a repository-mapped document. */
  readonly lifecycle?: string
  /** Content fingerprint of the cached Markdown. */
  readonly contentHash?: string
  /** Materialized stable-id path, for example `/PRJ-1/DOC-3`. */
  readonly path: string
  /** Sibling ordering key. */
  readonly sortKey: string
  /** Display title. */
  readonly title: string
  /** Document status. */
  readonly status?: string
  /** Visibility, defaulting to inherited. */
  readonly visibility: string
  /** Member id of the author. */
  readonly createdBy: string
  /** Metadata revision. */
  readonly rev: number
  /** Content revision. */
  readonly contentRev: number
  /** Fields without a column. */
  readonly props?: unknown
  /** Canonical Markdown projection; for `repo` documents the cached file text. */
  readonly md?: string
  /** Block tree truth for `source = matter`; never set for `repo`. */
  readonly blocks?: unknown
  /** Soft-delete instant, when trashed. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a document node. */
export interface DocumentInsert {
  /** Document id allocated by the caller. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Parent node id, when nested. */
  readonly parentId?: string
  /** Node kind. */
  readonly kind: string
  /** Content truth source. */
  readonly source: string
  /** Materialized stable-id path. */
  readonly path: string
  /** Sibling ordering key. */
  readonly sortKey: string
  /** Display title. */
  readonly title: string
  /** Author member id. */
  readonly createdBy: string
  /** Visibility. */
  readonly visibility: string
  /** Creation instant. */
  readonly createdAt: number
  /** Project scope, when any. */
  readonly projectId?: string
  /** Document status. */
  readonly status?: string
  /** Canonical Markdown, when the node starts with content. */
  readonly md?: string
  /** Block tree, when the node starts with content. */
  readonly blocks?: unknown
  /** Extension fields. */
  readonly props?: unknown
  /** Repository identity. */
  readonly repoId?: string
  /** Path inside the repository. */
  readonly repoPath?: string
  /** Repository revision. */
  readonly repoRef?: string
  /** Document tier. */
  readonly docTier?: string
  /** Note lifecycle. */
  readonly lifecycle?: string
  /** Markdown fingerprint. */
  readonly contentHash?: string
}

/** Mutable metadata on a document node. */
export interface DocumentMetaPatch {
  /** New title. */
  readonly title?: string
  /** New status; `null` clears it. */
  readonly status?: string | null
  /** New visibility. */
  readonly visibility?: string
  /** New parent; `null` moves to the root. */
  readonly parentId?: string | null
  /** New materialized path. */
  readonly path?: string
  /** New sibling order. */
  readonly sortKey?: string
  /** New project scope; `null` clears it. */
  readonly projectId?: string | null
  /** Replacement extension fields. */
  readonly props?: unknown
  /** New Markdown fingerprint. */
  readonly contentHash?: string
  /** New repository revision. */
  readonly repoRef?: string
}

/** Document tree persistence. */
export interface DocumentStore {
  /**
   * Insert one node.
   * @param record - node fields.
   */
  insert(record: DocumentInsert): void
  /**
   * Read one node, soft-deleted included.
   * @param id - document id.
   * @returns the node, or `undefined`.
   */
  get(id: string): DocumentRecord | undefined
  /**
   * List a workspace's nodes in path order.
   * @param workspaceId - owning workspace.
   * @param options - include soft-deleted nodes.
   * @returns nodes.
   */
  list(workspaceId: string, options?: { readonly includeDeleted?: boolean }): readonly DocumentRecord[]
  /**
   * Apply a metadata patch under a revision check.
   * @param id - document id.
   * @param baseRev - revision the caller read.
   * @param patch - fields to change.
   * @param updatedAt - write instant.
   * @returns the updated node.
   */
  updateMeta(id: string, baseRev: number, patch: DocumentMetaPatch, updatedAt: number): DocumentRecord
  /**
   * Replace content under a content-revision check.
   * @param id - document id.
   * @param baseContentRev - content revision the caller read.
   * @param content - Markdown, block tree, or both.
   * @param updatedAt - write instant.
   * @returns the updated node.
   */
  updateContent(
    id: string,
    baseContentRev: number,
    content: { readonly md: string; readonly blocks?: unknown },
    updatedAt: number,
  ): DocumentRecord
  /**
   * Soft-delete a node.
   * @param id - document id.
   * @param deletedAt - soft-delete instant.
   */
  softDelete(id: string, deletedAt: number): void
  /**
   * Rewrite materialized paths after a structural move.
   * @param updates - id to new path pairs.
   */
  writePaths(updates: readonly { readonly id: string; readonly path: string }[]): void
}


/** One work item. */
export interface IssueRecord {
  /** Work-item id, `ISS-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Project scope, when any. */
  readonly projectId?: string
  /** Parent work item, when nested. */
  readonly parentId?: string
  /** Display title. */
  readonly title: string
  /** Status from the shared vocabulary. */
  readonly status: string
  /** Type aligned with the native GitHub Issue Type. */
  readonly issueType: string
  /** `kind/*` label value, when set. */
  readonly kind?: string
  /** Priority from the shared vocabulary. */
  readonly priority?: string
  /** `area/*` label values. */
  readonly areas: readonly string[]
  /** Remaining label values. */
  readonly labels: readonly string[]
  /** Milestone name, when set. */
  readonly milestone?: string
  /** Start date as an ISO date. */
  readonly startDate?: string
  /** Due date as an ISO date. */
  readonly dueDate?: string
  /** Sibling ordering key. */
  readonly sortKey: string
  /** Author member id. */
  readonly createdBy: string
  /** Reason recorded when closing without a deliverable. */
  readonly noDeliverableReason?: string
  /** Metadata revision. */
  readonly rev: number
  /** Content revision. */
  readonly contentRev: number
  /** Fields without a column. */
  readonly props?: unknown
  /** Canonical Markdown projection. */
  readonly md?: string
  /** Block tree truth. */
  readonly blocks?: unknown
  /** Soft-delete instant, when in the trash. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a work item. */
export interface IssueInsert {
  /** Work-item id allocated by the caller. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Display title. */
  readonly title: string
  /** Status. */
  readonly status: string
  /** Type. */
  readonly issueType: string
  /** Sibling ordering key. */
  readonly sortKey: string
  /** Author member id. */
  readonly createdBy: string
  /** Creation instant. */
  readonly createdAt: number
  /** Project scope. */
  readonly projectId?: string
  /** Parent work item. */
  readonly parentId?: string
  /** `kind/*` value. */
  readonly kind?: string
  /** Priority. */
  readonly priority?: string
  /** `area/*` values. */
  readonly areas?: readonly string[]
  /** Remaining labels. */
  readonly labels?: readonly string[]
  /** Milestone. */
  readonly milestone?: string
  /** Start date. */
  readonly startDate?: string
  /** Due date. */
  readonly dueDate?: string
  /** Extension fields. */
  readonly props?: unknown
  /** Canonical Markdown. */
  readonly md?: string
  /** Block tree. */
  readonly blocks?: unknown
}

/** Mutable fields on a work item. */
export interface IssuePatch {
  /** New title. */
  readonly title?: string
  /** New status. */
  readonly status?: string
  /** New kind; `null` clears it. */
  readonly kind?: string | null
  /** New priority; `null` clears it. */
  readonly priority?: string | null
  /** Replacement `area/*` values. */
  readonly areas?: readonly string[]
  /** Replacement remaining labels. */
  readonly labels?: readonly string[]
  /** New milestone; `null` clears it. */
  readonly milestone?: string | null
  /** New due date; `null` clears it. */
  readonly dueDate?: string | null
  /** New project scope; `null` clears it. */
  readonly projectId?: string | null
  /** New parent; `null` clears it. */
  readonly parentId?: string | null
  /** New sibling order. */
  readonly sortKey?: string
  /** Recorded reason for closing without a deliverable; `null` clears it. */
  readonly noDeliverableReason?: string | null
  /** Replacement extension fields. */
  readonly props?: unknown
}

/** One delivery or reference link between a work item and a document. */
export interface DocumentLinkRecord {
  /** Work-item id. */
  readonly issueId: string
  /** Document id. */
  readonly documentId: string
  /** Role the document plays. */
  readonly role: string
  /** Member who created the link. */
  readonly createdBy: string
  /** Creation instant. */
  readonly createdAt: number
}

/** Work-item persistence. */
export interface IssueStore {
  /**
   * Insert one work item.
   * @param record - row fields.
   */
  insert(record: IssueInsert): void
  /**
   * Read one work item, trashed included.
   * @param id - work-item id.
   * @returns the row, or `undefined`.
   */
  get(id: string): IssueRecord | undefined
  /**
   * List a workspace's work items in creation order.
   * @param workspaceId - owning workspace.
   * @param options - include trashed rows.
   * @returns rows.
   */
  list(workspaceId: string, options?: { readonly includeDeleted?: boolean }): readonly IssueRecord[]
  /**
   * Apply a metadata patch under a revision check.
   * @param id - work-item id.
   * @param baseRev - revision the caller read.
   * @param patch - fields to change.
   * @param updatedAt - write instant.
   * @returns the updated row.
   */
  update(id: string, baseRev: number, patch: IssuePatch, updatedAt: number): IssueRecord
  /**
   * Replace content under a content-revision check.
   * @param id - work-item id.
   * @param baseContentRev - content revision the caller read.
   * @param content - Markdown and block tree.
   * @param updatedAt - write instant.
   * @returns the updated row.
   */
  updateContent(
    id: string,
    baseContentRev: number,
    content: { readonly md: string; readonly blocks?: unknown },
    updatedAt: number,
  ): IssueRecord
  /**
   * Replace the assignee set.
   * @param issueId - work-item id.
   * @param memberIds - assignee member ids; the empty list clears them.
   * @param at - write instant.
   */
  setAssignees(issueId: string, memberIds: readonly string[], at: number): void
  /**
   * Read the assignee set.
   * @param issueId - work-item id.
   * @returns assignee member ids in assignment order.
   */
  assignees(issueId: string): readonly string[]
  /**
   * Bump the metadata revision without changing a field, for changes that live
   * in a relation table such as assignees or document links.
   * @param id - work-item id.
   * @param updatedAt - write instant.
   * @returns the updated row.
   */
  touch(id: string, updatedAt: number): IssueRecord
  /**
   * Soft-delete or restore one work item.
   * @param id - work-item id.
   * @param deletedAt - trash instant, or `null` to restore.
   * @param updatedAt - write instant.
   */
  setDeleted(id: string, deletedAt: number | null, updatedAt: number): void
}

/** Document link persistence. */
export interface DocumentLinkStore {
  /**
   * Add one link.
   * @param link - link fields.
   */
  add(link: DocumentLinkRecord): void
  /**
   * Remove one link.
   * @param issueId - work-item id.
   * @param documentId - document id.
   * @param role - role to drop.
   * @returns how many rows were removed.
   */
  remove(issueId: string, documentId: string, role: string): number
  /**
   * List a work item's links.
   * @param issueId - work-item id.
   * @returns links in creation order.
   */
  list(issueId: string): readonly DocumentLinkRecord[]
}

/** Result of one online backup. */
export interface BackupResult {  /** Absolute path of the written copy. */
  readonly path: string
  /** File size in bytes. */
  readonly bytes: number
  /** Completion time in epoch milliseconds. */
  readonly at: number
}

/** Listener invoked after a top-level transaction commits. */
export type CommitListener = (outboxSeqs: readonly number[]) => void

/** Server-side database handle. */
export interface MatterDb {
  /**
   * Run a synchronous write transaction.
   *
   * Top-level calls begin an immediate transaction; nested calls become
   * savepoints, so composed domain writes commit or roll back as one unit. The
   * callback must not return a promise.
   * @param fn - synchronous body receiving the repository set.
   * @returns the callback's result after commit.
   */
  transaction<T>(fn: (tx: MatterTransaction) => T): T
  /**
   * Run a read-only transaction.
   * @param fn - synchronous body receiving the repository set.
   * @returns the callback's result.
   */
  read<T>(fn: (tx: MatterTransaction) => T): T
  /**
   * Write a consistent copy of the live database.
   * @param path - destination file; parent directories are created.
   * @param at - completion time in epoch milliseconds; defaults to now.
   * @returns the backup record.
   */
  backup(path: string, at?: number): BackupResult
  /**
   * Run `PRAGMA integrity_check`.
   * @param path - database to check; defaults to the open handle.
   * @returns `ok`, or the checker's complaint.
   */
  integrity(path?: string): string
  /**
   * Observe commits, receiving the outbox sequences written by each one.
   * @param listener - called after commit, never inside the transaction.
   * @returns the disposer that stops observation.
   */
  onCommitted(listener: CommitListener): () => void
  /** Close the connection; further calls fail with `storage/closed`. */
  close(): void
}
