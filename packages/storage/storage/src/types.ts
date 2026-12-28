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

import type {
  ChannelCursorStore,
  ChannelHandoffStore,
  ChannelMessageStore,
  ChannelParticipantStore,
  ChannelStore,
  ChannelUsageStore,
} from "./channel.ts"

import type { ChannelWebhookStore } from "./webhook.ts"
import type { ChannelApprovalStore } from "./approval.ts"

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
   * Find one row by its deduplication token inside the active workspace.
   * @param uid - deduplication token stored on append.
   * @returns the stored row, or undefined when no row carries the token.
   */
  findByUid(uid: string): ActivityRow | undefined
  /**
   * Read one entity's history in ascending sequence order.
   * @param entityKind - entity family.
   * @param entityId - entity id inside that family.
   * @param limit - maximum rows; defaults to 100.
   * @returns ascending rows.
   */
  list(entityKind: string, entityId: string, limit?: number): readonly ActivityRow[]
  /**
   * Read one entity's newest activity rows in descending sequence order.
   * @param entityKind - entity family.
   * @param entityId - entity id inside that family.
   * @param options - exclusive upper sequence cursor and page size.
   * @returns newest-first rows.
   */
  listNewest(entityKind: string, entityId: string, options?: {
    readonly beforeSeq?: number
    readonly limit?: number
  }): readonly ActivityRow[]
  /**
   * Newest activity instant for one entity, or undefined when it has none.
   * @param entityKind - entity family.
   * @param entityId - entity id inside that family.
   * @returns maximum `at` across the entity's rows, independent of sequence order.
   */
  latestAt(entityKind: string, entityId: string): number | undefined
  /**
   * Read one workspace's history in ascending order, for projections.
   * @param workspaceId - owning workspace.
   * @param options - cursor and page size; omit `since` to start at the beginning.
   * @returns ascending rows.
   */
  listWorkspace(workspaceId: string, options?: {
    readonly since?: number
    readonly limit?: number
  }): readonly ActivityRow[]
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
  /**
   * Lowest retained sequence; `head() + 1` when the outbox is empty.
   *
   * A subscriber whose cursor is below this value has lost events to retention and
   * must reset. Returning the floor is how that gets detected instead of silently
   * skipping rows.
   * @returns the lowest sequence still readable.
   */
  minSeq(): number
  /**
   * Drop events written before a cutoff.
   * @param at - cutoff in epoch milliseconds; rows with `at < cutoff` are removed.
   * @returns how many rows were removed.
   */
  prune(at: number): number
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
  /** Project roster members. */
  readonly projectMembers: ProjectMemberStore
  /** Project milestones. */
  readonly projectMilestones: ProjectMilestoneStore
  /** Project progress updates (health reports). */
  readonly projectUpdates: ProjectUpdateStore
  /** Saved project and workspace view configurations (lenses, not records). */
  readonly savedViews: SavedViewStore
  /** Teams owned by the workspace. */
  readonly teams: TeamStore
  /** Team member rosters and roles. */
  readonly teamMembers: TeamMemberStore
  /** Documents. */
  readonly documents: DocumentStore
  /** Explicit entity relations (document-to-document links and future kinds). */
  readonly entityRelations: EntityRelationStore
  /** Work items. */
  readonly issues: IssueStore
  /** Workspace-defined custom work-item properties and their values. */
  readonly issueProperties: IssuePropertyStore
  /** Workspace-defined custom labels (archived rows retained for display). */
  readonly labels: LabelStore
  /** Work item to document links. */
  readonly links: DocumentLinkStore
  /** Derived citation edges. Tooling only: domains never write these by hand. */
  readonly edges: EntityEdgeStore
  /** Accounts. */
  readonly users: UserStore
  /** Workspaces, memberships and invitations. */
  readonly workspaces: WorkspaceStore
  /** Login sessions and personal tokens. */
  readonly sessions: SessionStore
  /** External account bindings. */
  readonly externalIdentities: ExternalIdentityStore
  /** Per-resource explicit grants (private documents and later teams/channels). */
  readonly resourceGrants: ResourceGrantStore
  /** Agent Channel worker presence registrations and heartbeats. */
  readonly channelWorkers: ChannelWorkerStore
  /** One-time Agent registration codes. */
  readonly agentRegistrationCodes: AgentRegistrationCodeStore
  /** Worker-reported runtime session links to work items. */
  readonly sessionLinks: SessionLinkStore
  /** Projected activity timeline. */
  readonly timeline: TimelineStore
  /** Comments and one-level replies. */
  readonly comments: CommentStore
  /** Watch subscriptions. */
  readonly watches: WatchStore
  /** Per-member notifications. */
  readonly notifications: NotificationStore
  /** External system links (GitHub issues and later PRs). */
  readonly externalLinks: ExternalLinkStore
  /** Agent Channel containers. */
  readonly agentChannels: ChannelStore
  /** Channel-local participant roles. */
  readonly channelParticipants: ChannelParticipantStore
  /** Append-only channel messages. */
  readonly channelMessages: ChannelMessageStore
  /** Optional reliable execution requests carried by channel messages. */
  readonly channelHandoffs: ChannelHandoffStore
  /** Explicit token/tool usage ledger per Handoff attempt. */
  readonly channelUsage: ChannelUsageStore
  /** Per-channel webhook subscriptions and durable delivery rows. */
  readonly channelWebhooks: ChannelWebhookStore
  /** Human-in-the-loop runtime permission requests bound to leased handoff attempts. */
  readonly channelApprovals: ChannelApprovalStore
  /** Per-member read/ack progress inside channels. */
  readonly channelCursors: ChannelCursorStore
}

/** One project row. */
export interface ProjectRecord {
  /** Project id, `PRJ-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Team the project belongs to, when any. */
  readonly teamId?: string
  /** Short human key, unique per workspace among live projects. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Workflow status: planned, active, paused, completed or canceled; legacy rows may still say archived. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Member id of the project lead, when assigned. */
  readonly leadId?: string
  /** DSH workspace directory this project groups, when linked. */
  readonly dshWorkspaceId?: string
  /** Flat project labels; empty when unlabeled. */
  readonly labels: readonly string[]
  /** Short project summary shown on cards and in search; never a body copy. */
  readonly summary?: string
  /** Project icon key or emoji; presentation only. */
  readonly icon?: string
  /** Project accent color key from the shared palette; presentation only. */
  readonly color?: string
  /** Desired progress-update cadence; off or absent means stale is not derived. */
  readonly updateCadence?: string
  /** Planned start as a civil date; coarse periods store their first day. */
  readonly startDate?: string
  /** Resolution of startDate; default day when a date is present without one. */
  readonly startResolution?: string
  /** Planned target as a civil date; coarse periods store their first day. */
  readonly targetDate?: string
  /** Resolution of targetDate; default day when a date is present without one. */
  readonly targetResolution?: string
  /** First instant the project entered active, epoch ms. */
  readonly startedAt?: number
  /** Instant the project entered completed, cleared when leaving it. */
  readonly completedAt?: number
  /** Instant the project entered canceled, cleared when leaving it. */
  readonly canceledAt?: number
  /** Instant the project was archived; archive is visibility, not a workflow status. */
  readonly archivedAt?: number
  /** Matter document backing the project overview, once created. */
  readonly overviewDocumentId?: string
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
  /** Team the project belongs to, when any. */
  readonly teamId?: string
  /** Short human key. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Workflow status. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Project lead member id, when assigned. */
  readonly leadId?: string
  /** Linked DSH workspace, when any. */
  readonly dshWorkspaceId?: string
  /** Flat project labels. */
  readonly labels?: readonly string[]
  /** Short project summary. */
  readonly summary?: string
  /** Project icon key or emoji. */
  readonly icon?: string
  /** Project accent color key. */
  readonly color?: string
  /** Desired progress-update cadence. */
  readonly updateCadence?: string
  /** Planned start civil date. */
  readonly startDate?: string
  /** Start date resolution. */
  readonly startResolution?: string
  /** Planned target civil date. */
  readonly targetDate?: string
  /** Target date resolution. */
  readonly targetResolution?: string
  /** First active instant. */
  readonly startedAt?: number
  /** Completion instant. */
  readonly completedAt?: number
  /** Cancellation instant. */
  readonly canceledAt?: number
  /** Archive instant. */
  readonly archivedAt?: number
  /** Overview document pointer. */
  readonly overviewDocumentId?: string
  /** Fields without a column. */
  readonly props?: unknown
  /** Creation instant. */
  readonly createdAt: number
}

/** Mutable fields on a project. `null` clears a nullable scalar; `labels` replaces the array. */
export interface ProjectPatch {
  /** New title. */
  readonly title?: string
  /** New team; `null` clears it. */
  readonly teamId?: string | null
  /** New workflow status. */
  readonly status?: string
  /** New priority; `null` clears it. */
  readonly priority?: string | null
  /** New lead; `null` clears it. */
  readonly leadId?: string | null
  /** New linked DSH workspace; `null` clears it. */
  readonly dshWorkspaceId?: string | null
  /** Replacement labels; empty array clears. */
  readonly labels?: readonly string[]
  /** New short summary; `null` clears it. */
  readonly summary?: string | null
  /** New project icon key; `null` clears it. */
  readonly icon?: string | null
  /** New project accent color key; `null` clears it. */
  readonly color?: string | null
  /** New update cadence; `null` clears it to off. */
  readonly updateCadence?: string | null
  /** New start date; `null` clears date and resolution. */
  readonly startDate?: string | null
  /** New start resolution; `null` resets to day when a date exists. */
  readonly startResolution?: string | null
  /** New target date; `null` clears date and resolution. */
  readonly targetDate?: string | null
  /** New target resolution; `null` resets to day when a date exists. */
  readonly targetResolution?: string | null
  /** First active instant; `null` clears. */
  readonly startedAt?: number | null
  /** Completion instant; `null` clears. */
  readonly completedAt?: number | null
  /** Cancellation instant; `null` clears. */
  readonly canceledAt?: number | null
  /** Archive instant; `null` unarchives. */
  readonly archivedAt?: number | null
  /** Overview document pointer; `null` clears. */
  readonly overviewDocumentId?: string | null
  /** Soft-delete instant; `null` restores a trashed project. */
  readonly deletedAt?: number | null
  /** Replacement extension fields. */
  readonly props?: unknown
}

/** One team; visibility narrows a team-private resource set to its members. */
export interface TeamRecord {
  /** Team id, `TEAM-<n>`. */
  readonly id: string
  /** Owning workspace (organization). */
  readonly workspaceId: string
  /** Display name. */
  readonly name: string
  /** Slug unique among live teams in the workspace. */
  readonly slug: string
  /** `workspace` or `private`. */
  readonly visibility: string
  /** Creator member id. */
  readonly createdBy: string
  /** Creation instant, epoch ms. */
  readonly createdAt: number
  /** Last write instant, epoch ms. */
  readonly updatedAt: number
  /** Archive instant, when archived. */
  readonly archivedAt?: number
}

/** Fields accepted when inserting a team. */
export interface TeamInsert {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly visibility: string
  readonly createdBy: string
  readonly createdAt: number
}

/** Mutable fields on a team; `null` clears archivedAt. */
export interface TeamPatch {
  readonly name?: string
  readonly slug?: string
  readonly visibility?: string
  readonly archivedAt?: number | null
}

/** Team persistence. */
export interface TeamStore {
  insert(record: TeamInsert): void
  get(id: string): TeamRecord | undefined
  list(workspaceId: string, options?: { readonly includeArchived?: boolean }): readonly TeamRecord[]
  findBySlug(workspaceId: string, slug: string): TeamRecord | undefined
  update(id: string, patch: TeamPatch, updatedAt: number): TeamRecord
}

/** One team member row with its resource-level role. */
export interface TeamMemberRecord {
  readonly teamId: string
  readonly memberId: string
  readonly role: string
  readonly addedBy: string
  readonly addedAt: number
}

/** Fields accepted when replacing one team's roster. */
export interface TeamMemberInsert {
  readonly memberId: string
  readonly role: string
}

/** Team roster persistence. */
export interface TeamMemberStore {
  list(teamId: string): readonly TeamMemberRecord[]
  replace(teamId: string, members: readonly TeamMemberInsert[], addedBy: string, at: number): void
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
   * @param options - include soft-deleted rows and/or archived rows; archived rows are included unless `includeArchived` is explicitly false.
   * @returns rows.
   */
  list(workspaceId: string, options?: { readonly includeDeleted?: boolean; readonly includeArchived?: boolean }): readonly ProjectRecord[]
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
  /**
   * Permanently remove one trashed project row after domain preconditions pass.
   * @param id - project id.
   */
  delete(id: string): void
}

/** One saved view configuration, a personal or shared lens over records. */
export interface SavedViewRecord {
  /** View id, `SV-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Scope family: project or workspace. */
  readonly scopeKind: string
  /** Owning project id or workspace id. */
  readonly scopeId: string
  /** Display name unique among live views in that scope. */
  readonly name: string
  /** Versioned view configuration; never records or query results. */
  readonly config: unknown
  /** Manual tab order key inside the scope. */
  readonly sortKey: string
  /** Optimistic-lock revision, starting at 1. */
  readonly rev: number
  /** Creator member id. */
  readonly createdBy: string
  /** Soft-delete instant. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a saved view. */
export interface SavedViewInsert {
  readonly id: string
  readonly workspaceId: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly name: string
  readonly config: unknown
  readonly sortKey: string
  readonly createdBy: string
  readonly createdAt: number
}

/** Mutable saved-view fields. */
export interface SavedViewPatch {
  readonly name?: string
  readonly config?: unknown
  readonly sortKey?: string
}

/** Saved-view persistence. */
export interface SavedViewStore {
  insert(record: SavedViewInsert): void
  get(id: string): SavedViewRecord | undefined
  list(workspaceId: string, scopeKind: string, scopeId: string, options?: { readonly includeDeleted?: boolean }): readonly SavedViewRecord[]
  update(id: string, baseRev: number, patch: SavedViewPatch, updatedAt: number): SavedViewRecord
  softDelete(id: string, baseRev: number, deletedAt: number | null, updatedAt: number): SavedViewRecord
  reorder(workspaceId: string, scopeKind: string, scopeId: string, ids: readonly string[], updatedAt: number): void
  /** Remove every live or soft-deleted row in one scope during a project purge. */
  deleteForScope(workspaceId: string, scopeKind: string, scopeId: string): void
}

/** One project roster row; membership is an audience, never an authorization grant. */
export interface ProjectMemberRecord {
  /** Owning project. */
  readonly projectId: string
  /** Workspace member (account) id. */
  readonly memberId: string
  /** Actor that added the member. */
  readonly addedBy: string
  /** Addition instant, epoch ms. */
  readonly addedAt: number
}

/** Roster persistence for projects. */
export interface ProjectMemberStore {
  /**
   * List one project's roster in addition order.
   * @param projectId - owning project.
   * @returns member rows.
   */
  list(projectId: string): readonly ProjectMemberRecord[]
  /**
   * Replace the whole roster in one transaction (delete removed, insert added).
   * @param projectId - owning project.
   * @param memberIds - next member set.
   * @param addedBy - actor performing the change.
   * @param at - write instant.
   */
  replace(projectId: string, memberIds: readonly string[], addedBy: string, at: number): void
}

/** One project milestone row. */
export interface ProjectMilestoneRecord {
  /** Milestone id, `MIL-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Owning project. */
  readonly projectId: string
  /** Display title, unique among a project's live milestones. */
  readonly title: string
  /** Description block tree truth. */
  readonly blocks?: unknown
  /** Description Markdown projection. */
  readonly md?: string
  /** Description revision, independent from metadata rev. */
  readonly contentRev: number
  /** Metadata revision. */
  readonly rev: number
  /** Manual order key inside the project. */
  readonly sortKey: string
  /** Optional target civil date, day precision. */
  readonly targetDate?: string
  /** Creator member id. */
  readonly createdBy: string
  /** Soft-delete instant. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a milestone. */
export interface ProjectMilestoneInsert {
  readonly id: string
  readonly workspaceId: string
  readonly projectId: string
  readonly title: string
  readonly blocks?: unknown
  readonly md?: string
  readonly sortKey: string
  readonly targetDate?: string
  readonly createdBy: string
  readonly createdAt: number
}

/** Mutable milestone metadata; `null` clears a nullable field. */
export interface ProjectMilestonePatch {
  readonly title?: string
  readonly targetDate?: string | null
}

/** Milestone persistence. */
export interface ProjectMilestoneStore {
  /** Insert one milestone with rev=1 and contentRev=1. */
  insert(record: ProjectMilestoneInsert): void
  /** Read one row including soft-deleted. */
  get(id: string): ProjectMilestoneRecord | undefined
  /** List one project's milestones in sort order; live rows only unless `includeDeleted`. */
  list(workspaceId: string, projectId: string, options?: { readonly includeDeleted?: boolean }): readonly ProjectMilestoneRecord[]
  /** Update title/targetDate under `rev`. */
  update(id: string, baseRev: number, patch: ProjectMilestonePatch, updatedAt: number): ProjectMilestoneRecord
  /** Replace description content under `contentRev`. */
  updateContent(id: string, baseContentRev: number, content: { readonly md: string; readonly blocks?: unknown }, updatedAt: number): ProjectMilestoneRecord
  /** Soft-delete or restore under `rev`. */
  softDelete(id: string, baseRev: number, deletedAt: number | null, updatedAt: number): ProjectMilestoneRecord
  /** Rewrite order keys for all ids in one project, bumping each row's rev. */
  reorder(projectId: string, ids: readonly string[], updatedAt: number): void
}

/** One project progress update row. */
export interface ProjectUpdateRecord {
  /** Update id, `PUP-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Owning project. */
  readonly projectId: string
  /** Author member id. */
  readonly authorId: string
  /** Reported health: on-track, at-risk or off-track. */
  readonly health: string
  /** Description block tree truth. */
  readonly blocks?: unknown
  /** Markdown projection. */
  readonly md?: string
  /** Description revision. */
  readonly contentRev: number
  /** Metadata revision. */
  readonly rev: number
  /** Frozen progress snapshot captured when the report was first published. */
  readonly snapshot: unknown
  /** Last edit instant, when edited after creation. */
  readonly editedAt?: number
  /** Soft-delete instant. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a published project update. */
export interface ProjectUpdateInsert {
  readonly id: string
  readonly workspaceId: string
  readonly projectId: string
  readonly authorId: string
  readonly health: string
  readonly blocks?: unknown
  readonly md?: string
  readonly snapshot: unknown
  readonly createdAt: number
}

/** Project update persistence. */
export interface ProjectUpdateStore {
  /** Insert one update with rev=1 and contentRev=1. */
  insert(record: ProjectUpdateInsert): void
  /** Read one row including soft-deleted. */
  get(id: string): ProjectUpdateRecord | undefined
  /** List one project's updates, newest first; live rows only unless `includeDeleted`. */
  list(workspaceId: string, projectId: string, options?: { readonly includeDeleted?: boolean }): readonly ProjectUpdateRecord[]
  /** Change reported health under `rev`, recording `editedAt`. */
  updateHealth(id: string, baseRev: number, health: string, editedAt: number, updatedAt: number): ProjectUpdateRecord
  /** Replace body content under `contentRev`, recording `editedAt`. */
  updateContent(id: string, baseContentRev: number, content: { readonly md: string; readonly blocks?: unknown }, editedAt: number, updatedAt: number): ProjectUpdateRecord
  /** Soft-delete under `rev`. */
  softDelete(id: string, baseRev: number, deletedAt: number, updatedAt: number): ProjectUpdateRecord
}

/** One document tree node. */
export interface DocumentRecord {
  /** Document id, `DOC-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Project the document belongs to, when scoped to one. */
  readonly projectId?: string
  /** Team the document belongs to, when any. */
  readonly teamId?: string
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
  /** Disk modification time of the repository file in epoch milliseconds, for `source = repo`. */
  readonly repoModifiedAt?: number
  /** Materialized stable-id path, for example `/PRJ-1/DOC-3`. */
  readonly path: string
  /** Sibling ordering key. */
  readonly sortKey: string
  /** Display title. */
  readonly title: string
  /** Document status. */
  readonly status?: string
  /** Workspace user labels; system tags (source, tier, lifecycle) are derived, never stored. */
  readonly labels: readonly string[]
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
  /** Team scope, when any. */
  readonly teamId?: string
  /** Document status. */
  readonly status?: string
  /** Workspace user labels. */
  readonly labels?: readonly string[]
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
  /** Disk modification time of the repository file in epoch milliseconds, for `source = repo`. */
  readonly repoModifiedAt?: number
}

/** Mutable metadata on a document node. */
export interface DocumentMetaPatch {
  /** New title. */
  readonly title?: string
  /** New status; `null` clears it. */
  readonly status?: string | null
  /** New visibility. */
  readonly visibility?: string
  /** Replacement user labels; an empty array clears. */
  readonly labels?: readonly string[]
  /** New parent; `null` moves to the root. */
  readonly parentId?: string | null
  /** New materialized path. */
  readonly path?: string
  /** New sibling order. */
  readonly sortKey?: string
  /** New project scope; `null` clears it. */
  readonly projectId?: string | null
  /** New team scope; `null` clears it. */
  readonly teamId?: string | null
  /** Replacement extension fields. */
  readonly props?: unknown
  /** New Markdown fingerprint. */
  readonly contentHash?: string
  /** Disk modification time of the repository file; `null` clears it. */
  readonly repoModifiedAt?: number | null
  /** New repository revision. */
  readonly repoRef?: string
  /** New path inside the repository; moving a repository document keeps its id. */
  readonly repoPath?: string
  /** New document tier; `null` clears it. */
  readonly docTier?: string | null
  /** New note lifecycle; `null` clears it. */
  readonly lifecycle?: string | null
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
   * List one repository's live documents in path order.
   * @param workspaceId - owning workspace.
   * @param repoId - repository identity.
   * @returns live rows.
   */
  listByRepo(workspaceId: string, repoId: string): readonly DocumentRecord[]
  /**
   * Read one live document by its repository path.
   * @param workspaceId - owning workspace.
   * @param repoId - repository identity.
   * @param repoPath - path inside the repository.
   * @returns the node, or `undefined`.
   */
  findByRepoPath(workspaceId: string, repoId: string, repoPath: string): DocumentRecord | undefined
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
  /** Team scope, when any. */
  readonly teamId?: string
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
  /** Legacy free-text milestone marker kept read-only for rows without a project. */
  readonly milestone?: string
  /** Project-owned milestone reference, valid only when it belongs to the same project. */
  readonly milestoneId?: string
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
  /** Team scope. */
  readonly teamId?: string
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
  /** Legacy free-text milestone marker. */
  readonly milestone?: string
  /** Project-owned milestone reference. */
  readonly milestoneId?: string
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
  /** New issue type. */
  readonly issueType?: string
  /** New start date; `null` clears it. */
  readonly startDate?: string | null
  /** New kind; `null` clears it. */
  readonly kind?: string | null
  /** New priority; `null` clears it. */
  readonly priority?: string | null
  /** Replacement `area/*` values. */
  readonly areas?: readonly string[]
  /** Replacement remaining labels. */
  readonly labels?: readonly string[]
  /** New legacy milestone text; `null` clears it. */
  readonly milestone?: string | null
  /** New project milestone reference; `null` clears it. */
  readonly milestoneId?: string | null
  /** New due date; `null` clears it. */
  readonly dueDate?: string | null
  /** New project scope; `null` clears it. */
  readonly projectId?: string | null
  /** New team scope; `null` clears it. */
  readonly teamId?: string | null
  /** New parent; `null` clears it. */
  readonly parentId?: string | null
  /** New sibling order. */
  readonly sortKey?: string
  /** Recorded reason for closing without a deliverable; `null` clears it. */
  readonly noDeliverableReason?: string | null
  /** Replacement extension fields. */
  readonly props?: unknown
}

/**
 * One explicit relation between two entities in a workspace. The stored row is
 * directed from source to target; reads treat document relations as undirected.
 * Relation types stay data-driven strings so new roles need no migration.
 */
export interface EntityRelationRecord {
  /** Relation id, `REL-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Source entity family, for example `document`. */
  readonly sourceKind: string
  /** Source entity id. */
  readonly sourceId: string
  /** Target entity family. */
  readonly targetKind: string
  /** Target entity id. */
  readonly targetId: string
  /** Relation type; defaults to `related`. */
  readonly relationType: string
  /** Optional reserved role. */
  readonly role?: string
  /** Optional short description shown beside the relation. */
  readonly description?: string
  /** Origin: `manual`, `legacy_parent` or `sync`. */
  readonly origin: string
  /** Creator principal id. */
  readonly createdBy: string
  /** Creation instant. */
  readonly createdAt: number
  /** Soft-delete instant, when removed. */
  readonly deletedAt?: number
}

/** Fields accepted when inserting an entity relation. */
export interface EntityRelationInsert {
  readonly id: string
  readonly workspaceId: string
  readonly sourceKind: string
  readonly sourceId: string
  readonly targetKind: string
  readonly targetId: string
  readonly relationType: string
  readonly role?: string
  readonly description?: string
  readonly origin: string
  readonly createdBy: string
  readonly createdAt: number
}

/** Explicit entity relation persistence. */
export interface EntityRelationStore {
  /** Insert one relation. */
  insert(record: EntityRelationInsert): void
  /** Read one relation, soft-deleted included. */
  get(id: string): EntityRelationRecord | undefined
  /** Find a live duplicate edge. */
  findLive(workspaceId: string, sourceKind: string, sourceId: string, targetKind: string, targetId: string, relationType: string, origin: string): EntityRelationRecord | undefined
  /** List live relations touching one entity on either side. */
  listForEntity(workspaceId: string, kind: string, id: string): readonly EntityRelationRecord[]
  /** List every live relation in a workspace. */
  list(workspaceId: string): readonly EntityRelationRecord[]
  /** Soft-delete one relation. */
  softDelete(id: string, deletedAt: number): boolean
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
  list(workspaceId: string, options?: { readonly includeDeleted?: boolean; readonly projectId?: string; readonly milestoneId?: string }): readonly IssueRecord[]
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

/** One workspace-level custom property defined for work items. */
export interface IssuePropertyRecord {
  /** Property id, `PRP-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Display name, unique per workspace. */
  readonly name: string
  /** Property type: text, number, date, select, multi, checkbox, url, person or relation. */
  readonly type: string
  /** Ordered option labels for select and multi properties. */
  readonly options: readonly string[]
  /** Creation position inside the workspace. */
  readonly position: number
  /** Creation instant. */
  readonly createdAt: number
}

/** One workspace-defined custom label. */
export interface LabelRecord {
  /** Label id, `LBL-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Display name, unique among active labels in the workspace. */
  readonly name: string
  /** System palette color key (see `@matter/vocab` `LABEL_COLORS`). */
  readonly color: string
  /** Archive instant; archived labels stay readable for historical issue values. */
  readonly archivedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Workspace-defined custom labels. */
export interface LabelStore {
  /** List all labels of a workspace, including archived rows. */
  list(workspaceId: string): readonly LabelRecord[]
  /** Read one label. */
  get(id: string): LabelRecord | undefined
  /** Insert one label. */
  insert(record: LabelRecord): void
  /** Update one label's palette color. */
  updateColor(workspaceId: string, id: string, color: string, updatedAt: number): boolean
  /** Archive one label; issue values that already carry its name stay intact. */
  archive(workspaceId: string, id: string, archivedAt: number): boolean
}

/** One custom property value: text, number, date, option labels, checkbox boolean, url, person or relation id. */
export type IssuePropertyValue = string | number | boolean | readonly string[]

/** Custom work-item property definitions and per-issue values. */
export interface IssuePropertyStore {
  /**
   * List a workspace's properties in creation order.
   * @param workspaceId - owning workspace.
   * @returns properties.
   */
  list(workspaceId: string): readonly IssuePropertyRecord[]
  /**
   * Read one property.
   * @param id - property id.
   * @returns the property, or `undefined`.
   */
  get(id: string): IssuePropertyRecord | undefined
  /**
   * Find a property by exact name.
   * @param workspaceId - owning workspace.
   * @param name - property name.
   * @returns the property, or `undefined`.
   */
  findByName(workspaceId: string, name: string): IssuePropertyRecord | undefined
  /**
   * Insert one property.
   * @param record - row fields.
   */
  insert(record: IssuePropertyRecord): void
  /**
   * Replace one property's type and option labels.
   * @param workspaceId - owning workspace.
   * @param id - property id.
   * @param type - property type.
   * @param options - ordered option labels.
   * @returns whether a property row was updated.
   */
  update(workspaceId: string, id: string, type: string, options: readonly string[]): boolean
  /**
   * Delete every stored value for one property.
   * @param propertyId - property id.
   */
  clearValues(propertyId: string): void
  /**
   * Delete one property and every value stored under it.
   * @param workspaceId - owning workspace.
   * @param id - property id.
   * @returns whether a property row was removed.
   */
  remove(workspaceId: string, id: string): boolean
  /**
   * Read one issue's custom values keyed by property id.
   * @param issueId - work-item id.
   * @returns stored values.
   */
  values(issueId: string): Readonly<Record<string, IssuePropertyValue>>
  /**
   * Apply a partial value map; `null` clears one property's value.
   * @param issueId - work-item id.
   * @param patch - property id to value or null.
   * @param updatedAt - write instant.
   */
  setValues(issueId: string, patch: Readonly<Record<string, IssuePropertyValue | null>>, updatedAt: number): void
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
  /**
   * List the links that point at one document.
   * @param documentId - document id.
   * @returns links in creation order.
   */
  listByDocument(documentId: string): readonly DocumentLinkRecord[]
}

/**
 * One derived citation edge: a reference written in a source entity's content.
 *
 * Edges are not truth. They are derived from block trees or repository Markdown,
 * can be rebuilt at will, and are never written by a user directly.
 */
export interface EntityEdgeRecord {
  /** Workspace the source lives in. */
  readonly workspaceId: string
  /** Source entity family: `document` or `issue`. */
  readonly sourceKind: string
  /** Source entity id. */
  readonly sourceId: string
  /** Target kind: `document`, `issue`, or `url`. */
  readonly targetKind: string
  /** Target id for managed entities, or the normalized URL. */
  readonly targetId: string
  /** Heading anchor or fragment, empty when none. */
  readonly anchor: string
  /** How the reference was written. */
  readonly origin: string
  /** Source block id for block trees, or the source line for Markdown. */
  readonly locator: string
  /** Text the author wrote for the reference. */
  readonly authorText: string
  /** Fragment of the source around the reference. */
  readonly snippet: string
  /** One-based line in repository Markdown, `0` for block trees. */
  readonly line: number
  /** Zero-based occurrence index inside the source, so identical repeats stay distinct. */
  readonly ordinal: number
}

/**
 * Derived citation-edge persistence.
 *
 * Only the rebuilder writes edges. There is deliberately no add or remove port
 * for callers; clearing and rebuilding is the only way to change them.
 */
export interface EntityEdgeStore {
  /**
   * Read every edge of one workspace in stable order.
   * @param workspaceId - workspace id.
   * @returns edges ordered by source then locator then target.
   */
  list(workspaceId: string): readonly EntityEdgeRecord[]
  /**
   * Read edges that point at one target.
   * @param workspaceId - workspace id.
   * @param targetKind - target kind.
   * @param targetId - target id or URL.
   * @returns edges ordered by source then locator then target.
   */
  listByTarget(workspaceId: string, targetKind: string, targetId: string): readonly EntityEdgeRecord[]
  /**
   * Read edges written by one source.
   * @param workspaceId - workspace id.
   * @param sourceKind - source family.
   * @param sourceId - source id.
   * @returns edges ordered by locator then target.
   */
  listBySource(workspaceId: string, sourceKind: string, sourceId: string): readonly EntityEdgeRecord[]
  /**
   * Drop every edge of one source in one workspace.
   * @param workspaceId - workspace id.
   * @param sourceKind - source family.
   * @param sourceId - source id.
   * @returns how many rows were removed.
   */
  clearSource(workspaceId: string, sourceKind: string, sourceId: string): number
  /**
   * Drop every edge of one workspace.
   * @param workspaceId - workspace id.
   * @returns how many rows were removed.
   */
  clearAll(workspaceId: string): number
  /**
   * Insert one derived edge.
   * @param edge - derived edge record.
   */
  insert(edge: EntityEdgeRecord): void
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

/** One account. */
export interface UserRecord {
  /** Account id. */
  readonly id: string
  /** Login email, unique across the database. */
  readonly email: string
  /** Display name. */
  readonly name: string
  /** Password hash (salt, parameters and digest); `undefined` for PAT-only agents. */
  readonly passwordHash: string | undefined
  /** `active` or `disabled`; disabled accounts cannot authenticate. */
  readonly status: string
  /** `human` or `agent` — display and audit only. */
  readonly kind: string
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting an account. */
export interface UserInsert {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly passwordHash?: string
  readonly status?: string
  readonly kind?: string
  readonly createdAt: number
}

/** Account persistence. */
export interface UserStore {
  /**
   * Insert one account.
   * @param record - row fields.
   * @throws StorageError `storage/conflict` when the email is taken.
   */
  insert(record: UserInsert): void
  /**
   * Read one account.
   * @param id - account id.
   * @returns the row, or `undefined`.
   */
  get(id: string): UserRecord | undefined
  /**
   * Read one account by email.
   * @param email - login email, compared verbatim.
   * @returns the row, or `undefined`.
   */
  findByEmail(email: string): UserRecord | undefined
  /**
   * Replace the password hash.
   * @param id - account id.
   * @param passwordHash - new hash.
   * @param updatedAt - write instant.
   */
  setPasswordHash(id: string, passwordHash: string, updatedAt: number): void
  /**
   * Enable or disable an account.
   * @param id - account id.
   * @param status - `active` or `disabled`.
   * @param updatedAt - write instant.
   */
  setStatus(id: string, status: string, updatedAt: number): void
  /**
   * Count accounts in the database, for the first-deployment guard.
   * @returns total account count.
   */
  count(): number
}

/** One workspace. */
export interface WorkspaceRecord {
  /** Workspace id. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** URL slug, unique. */
  readonly slug: string
  /** Free-form settings, when any. */
  readonly settings: Readonly<Record<string, unknown>> | undefined
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when inserting a workspace. */
export interface WorkspaceInsert {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly settings?: Readonly<Record<string, unknown>>
  readonly createdAt: number
}

/** One membership row. */
export interface MemberRecord {
  /** Owning workspace. */
  readonly workspaceId: string
  /** Account id. */
  readonly userId: string
  /** Workspace role; the only authorization input. */
  readonly role: string
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Fields accepted when upserting a membership. */
export interface MemberInsert {
  readonly workspaceId: string
  readonly userId: string
  readonly role: string
  readonly at: number
}

/** One pending invitation. */
export interface InviteRecord {
  /** Invite id. */
  readonly id: string
  /** Target workspace. */
  readonly workspaceId: string
  /** Invited email. */
  readonly email: string
  /** Role granted on acceptance. */
  readonly role: string
  /** Hash of the one-time token. */
  readonly tokenHash: string
  /** Expiry instant. */
  readonly expiresAt: number
  /** Acceptance instant, `undefined` while pending. */
  readonly acceptedAt: number | undefined
  /** Account that issued the invite. */
  readonly createdBy: string
  /** Creation instant. */
  readonly createdAt: number
}

/** Fields accepted when inserting an invite. */
export interface InviteInsert {
  readonly id: string
  readonly workspaceId: string
  readonly email: string
  readonly role: string
  readonly tokenHash: string
  readonly expiresAt: number
  readonly createdBy: string
  readonly createdAt: number
}

/** One explicit grant of one authorization action on one resource to one member. */
export interface ResourceGrantRecord {
  readonly workspaceId: string
  /** Resource family, for example `document`, `team` or `channel`. */
  readonly resourceKind: string
  readonly resourceId: string
  readonly memberId: string
  /** Authorization action the grant opens, for example `document.viewPrivate`. */
  readonly action: string
  readonly grantedBy: string
  readonly createdAt: number
}

/** Per-resource explicit grants. */
export interface ResourceGrantStore {
  /**
   * Insert or refresh one grant.
   * @param record - grant row.
   */
  grant(record: ResourceGrantRecord): void
  /**
   * Remove one grant.
   * @param workspaceId - owning workspace.
   * @param resourceKind - resource family.
   * @param resourceId - resource id.
   * @param memberId - member account id.
   * @param action - authorization action.
   * @returns whether a row was removed.
   */
  revoke(workspaceId: string, resourceKind: string, resourceId: string, memberId: string, action: string): boolean
  /**
   * Whether one member holds one grant on one resource.
   * @param workspaceId - owning workspace.
   * @param resourceKind - resource family.
   * @param resourceId - resource id.
   * @param memberId - member account id.
   * @param action - authorization action.
   * @returns whether the grant exists.
   */
  has(workspaceId: string, resourceKind: string, resourceId: string, memberId: string, action: string): boolean
  /**
   * List grants on one resource.
   * @param workspaceId - owning workspace.
   * @param resourceKind - resource family.
   * @param resourceId - resource id.
   * @returns grants in creation order.
   */
  listForResource(workspaceId: string, resourceKind: string, resourceId: string): readonly ResourceGrantRecord[]
}

/** One registered Agent Channel worker and its latest presence heartbeat. */
export interface ChannelWorkerRecord {
  readonly workspaceId: string
  readonly memberId: string
  readonly workerId: string
  readonly runtime: string
  readonly lastHeartbeatAt: number
  readonly registeredAt: number
  readonly updatedAt: number
}

/** Agent Channel worker presence store. */
export interface ChannelWorkerStore {
  /**
   * Insert or refresh one worker registration. `registeredAt` is preserved on update.
   * @param record - worker row.
   */
  upsert(record: ChannelWorkerRecord): void
  /**
   * Read one worker by workspace and member id.
   * @param workspaceId - owning workspace.
   * @param memberId - worker member account id.
   * @returns the worker row, or `undefined`.
   */
  get(workspaceId: string, memberId: string): ChannelWorkerRecord | undefined
  /**
   * List workers in one workspace.
   * @param workspaceId - owning workspace.
   * @returns rows in registration order.
   */
  list(workspaceId: string): readonly ChannelWorkerRecord[]
}

/** One one-time Agent onboarding code; only its hash is stored. */
export interface AgentRegistrationCodeRecord {
  readonly id: string
  readonly workspaceId: string
  readonly channelId: string
  readonly channelRole: string
  readonly role: string
  readonly scopes: readonly string[]
  readonly tokenName: string
  readonly tokenHash: string
  readonly createdBy: string
  readonly expiresAt: number
  readonly usedAt?: number
  readonly usedBy?: string
  readonly createdAt: number
}

/** One-time Agent registration code storage. */
export interface AgentRegistrationCodeStore {
  /**
   * Insert one registration code row.
   * @param record - code fields.
   */
  insert(record: AgentRegistrationCodeRecord): void
  /**
   * Find one registration code by token hash.
   * @param tokenHash - sha256 hex digest.
   * @returns the row, or `undefined`.
   */
  findByHash(tokenHash: string): AgentRegistrationCodeRecord | undefined
  /**
   * Mark one code used; returns false when already used or missing.
   * @param id - code id.
   * @param usedAt - consumption instant.
   * @param usedBy - consuming account id.
   * @returns whether a pending row was marked.
   */
  markUsed(id: string, usedAt: number, usedBy: string): boolean
}

/** One runtime session linked to a work item through an Agent Channel handoff. */
export interface SessionLinkRecord {
  readonly workspaceId: string
  readonly issueId: string
  readonly sessionId: string
  readonly provider: string
  readonly workerId: string
  readonly handoffId: string
  readonly createdAt: number
}

/** Worker-session link storage. */
export interface SessionLinkStore {
  /**
   * Insert one link; duplicate `(handoffId, sessionId)` is ignored.
   * @param record - link row.
   * @returns whether a new row was inserted.
   */
  insert(record: SessionLinkRecord): boolean
  /**
   * List links for one work item.
   * @param workspaceId - owning workspace.
   * @param issueId - work-item id.
   * @returns links in creation order.
   */
  listByIssue(workspaceId: string, issueId: string): readonly SessionLinkRecord[]
  /**
   * List links reported by one handoff.
   * @param workspaceId - owning workspace.
   * @param handoffId - channel handoff id.
   * @returns links in creation order.
   */
  listByHandoff(workspaceId: string, handoffId: string): readonly SessionLinkRecord[]
}

/** Workspace and membership persistence. */
export interface WorkspaceStore {
  /**
   * Insert one workspace.
   * @param record - row fields.
   * @throws StorageError `storage/conflict` when the slug is taken.
   */
  insertWorkspace(record: WorkspaceInsert): void
  /**
   * Read one workspace.
   * @param id - workspace id.
   * @returns the row, or `undefined`.
   */
  getWorkspace(id: string): WorkspaceRecord | undefined
  /**
   * Read one workspace by slug.
   * @param slug - URL slug.
   * @returns the row, or `undefined`.
   */
  findWorkspaceBySlug(slug: string): WorkspaceRecord | undefined
  /**
   * Update one workspace's editable fields. The slug is immutable.
   * @param id - workspace id.
   * @param patch - name and/or settings to replace; omitted fields stay.
   * @param updatedAt - write instant.
   * @returns the updated row, or `undefined` when missing.
   */
  updateWorkspace(
    id: string,
    patch: { readonly name?: string; readonly settings?: Readonly<Record<string, unknown>> },
    updatedAt: number,
  ): WorkspaceRecord | undefined
  /**
   * Insert or replace a membership.
   * @param record - workspace, account, role and instant.
   */
  upsertMember(record: MemberInsert): void
  /**
   * Read one membership.
   * @param workspaceId - owning workspace.
   * @param userId - account id.
   * @returns the row, or `undefined`.
   */
  getMember(workspaceId: string, userId: string): MemberRecord | undefined
  /**
   * List one workspace's members.
   * @param workspaceId - owning workspace.
   * @returns rows in creation order.
   */
  listMembers(workspaceId: string): readonly MemberRecord[]
  /**
   * Remove one membership.
   * @param workspaceId - owning workspace.
   * @param userId - account id.
   * @returns whether a row was removed.
   */
  deleteMember(workspaceId: string, userId: string): boolean
  /**
   * Insert one invitation.
   * @param record - row fields.
   */
  insertInvite(record: InviteInsert): void
  /**
   * Read one invitation by token hash.
   * @param tokenHash - hash of the invite token.
   * @returns the row, or `undefined`.
   */
  findInvite(tokenHash: string): InviteRecord | undefined
  /**
   * Mark an invitation accepted.
   * @param id - invite id.
   * @param at - acceptance instant.
   */
  acceptInvite(id: string, at: number): void
  /**
   * List one workspace's invitations.
   * @param workspaceId - owning workspace.
   * @returns rows in creation order.
   */
  listInvites(workspaceId: string): readonly InviteRecord[]
  /**
   * Delete one pending invitation.
   * @param workspaceId - owning workspace.
   * @param inviteId - invite id.
   * @returns whether a row was removed.
   */
  deleteInvite(workspaceId: string, inviteId: string): boolean
}

/** One login session. */
export interface SessionRecord {
  /** Session id. */
  readonly id: string
  /** Account the session belongs to. */
  readonly userId: string
  /** Hash of the session token. */
  readonly tokenHash: string
  /** Expiry instant. */
  readonly expiresAt: number
  /** Revocation instant, `undefined` while live. */
  readonly revokedAt: number | undefined
  /** Creation instant. */
  readonly createdAt: number
}

/** Fields accepted when inserting a session. */
export interface SessionInsert {
  readonly id: string
  readonly userId: string
  readonly tokenHash: string
  readonly expiresAt: number
  readonly createdAt: number
}

/** One personal access token. */
export interface PersonalTokenRecord {
  /** Token id. */
  readonly id: string
  /** Account the token belongs to. */
  readonly userId: string
  /** Human-readable label. */
  readonly name: string
  /** Granted scopes. */
  readonly scopes: readonly string[]
  /** Hash of the token secret. */
  readonly tokenHash: string
  /** Expiry instant, `undefined` for no expiry. */
  readonly expiresAt: number | undefined
  /** Revocation instant, `undefined` while live. */
  readonly revokedAt: number | undefined
  /** Creation instant. */
  readonly createdAt: number
}

/** Fields accepted when inserting a personal token. */
export interface PersonalTokenInsert {
  readonly id: string
  readonly userId: string
  readonly name: string
  readonly scopes: readonly string[]
  readonly tokenHash: string
  readonly expiresAt?: number
  readonly createdAt: number
}

/** Session and personal-token persistence. */
export interface SessionStore {
  /**
   * Insert one login session.
   * @param record - row fields.
   */
  insertSession(record: SessionInsert): void
  /**
   * Read one session by token hash.
   * @param tokenHash - hash of the presented token.
   * @returns the row, or `undefined`.
   */
  findSession(tokenHash: string): SessionRecord | undefined
  /**
   * Revoke one session.
   * @param id - session id.
   * @param at - revocation instant.
   */
  revokeSession(id: string, at: number): void
  /**
   * Revoke every live session of one account.
   * @param userId - account id.
   * @param at - revocation instant.
   * @returns how many rows were revoked.
   */
  revokeSessionsForUser(userId: string, at: number): number
  /**
   * Insert one personal token.
   * @param record - row fields.
   */
  insertToken(record: PersonalTokenInsert): void
  /**
   * Read one personal token by hash.
   * @param tokenHash - hash of the presented token.
   * @returns the row, or `undefined`.
   */
  findToken(tokenHash: string): PersonalTokenRecord | undefined
  /**
   * Revoke one personal token.
   * @param id - token id.
   * @param at - revocation instant.
   */
  revokeToken(id: string, at: number): void
  /**
   * List one account's tokens, revoked included.
   * @param userId - account id.
   * @returns rows in creation order.
   */
  listTokens(userId: string): readonly PersonalTokenRecord[]
  /**
   * List one account's sessions, revoked included.
   * @param userId - account id.
   * @returns rows in creation order.
   */
  listSessions(userId: string): readonly SessionRecord[]
  /**
   * Revoke every live personal token of one account.
   * @param userId - account id.
   * @param at - revocation instant.
   * @returns how many rows were revoked.
   */
  revokeTokensForUser(userId: string, at: number): number
}

/** One external account binding. */
export interface ExternalIdentityRecord {
  /** Matter member (account id). */
  readonly memberId: string
  /** Provider name, for example `github`. */
  readonly provider: string
  /** Provider-side id. */
  readonly externalId: string
  /** Provider-side login, when known. */
  readonly login: string | undefined
  /** Verification instant, `undefined` while unverified. */
  readonly verifiedAt: number | undefined
}

/** External account binding persistence. */
export interface ExternalIdentityStore {
  /**
   * Insert or replace one binding.
   * @param record - member, provider and provider-side id.
   */
  upsert(record: ExternalIdentityRecord): void
  /**
   * Read one binding.
   * @param provider - provider name.
   * @param externalId - provider-side id.
   * @returns the row, or `undefined`.
   */
  get(provider: string, externalId: string): ExternalIdentityRecord | undefined
  /**
   * List one member's bindings.
   * @param memberId - Matter member id.
   * @returns rows.
   */
  listForMember(memberId: string): readonly ExternalIdentityRecord[]
  /**
   * Resolve a provider-side login to the bound member.
   * @param provider - provider name.
   * @param login - provider-side login, compared case-insensitively.
   * @returns the matched record, or `undefined`.
   */
  findByLogin(provider: string, login: string): ExternalIdentityRecord | undefined
  /**
   * Remove one external binding by provider and provider-side id.
   * @param provider - provider name.
   * @param externalId - provider-side id.
   * @returns whether a row was removed.
   */
  remove(provider: string, externalId: string): boolean
}

/** One projected timeline entry. */
export interface TimelineEntry {
  /** Monotonic workspace cursor. */
  readonly seq: number
  /** Owning workspace. */
  readonly workspaceId: string
  /** Entity family the entry is about. */
  readonly subjectKind: string
  /** Entity id inside that family. */
  readonly subjectId: string
  /** Event name, for example `issue/created`. */
  readonly kind: string
  /** Actor id taken from the source record. */
  readonly actorId: string
  /** Session the entry came from, when it came from one. */
  readonly sessionId: string | undefined
  /** When it happened. */
  readonly at: number
  /** Minimal summary (`from` / `to`, title, counts); never the record itself. */
  readonly payload: Readonly<Record<string, unknown>> | undefined
  /** Who may see it. */
  readonly visibility: string
  /** Source family: `activity` / `session` / `external`. */
  readonly sourceKind: string
  /** Source row id inside that family; unique per entry. */
  readonly sourceId: string
}

/** Fields accepted when inserting a timeline entry. */
export interface TimelineInsert {
  readonly workspaceId: string
  readonly subjectKind: string
  readonly subjectId: string
  readonly kind: string
  readonly actorId: string
  readonly sessionId?: string
  readonly at: number
  readonly payload?: Readonly<Record<string, unknown>>
  readonly visibility: string
  readonly sourceKind: string
  readonly sourceId: string
}

/** Projected timeline persistence. */
export interface TimelineStore {
  /**
   * Insert one entry; a repeated `(sourceKind, sourceId)` is ignored.
   * @param entry - entry fields.
   * @returns whether a row was written.
   */
  insert(entry: TimelineInsert): boolean
  /**
   * Read one subject's entries in ascending order.
   * @param subjectKind - entity family.
   * @param subjectId - entity id.
   * @param options - cursor and limit.
   * @returns ascending entries.
   */
  list(subjectKind: string, subjectId: string, options?: {
    readonly since?: number
    readonly limit?: number
    readonly workspaceId?: string
  }): readonly TimelineEntry[]
  /**
   * Drop one workspace's entries, used before a rebuild.
   * @param workspaceId - workspace id.
   * @returns how many rows were removed.
   */
  clearWorkspace(workspaceId: string): number
}

/** One comment on an entity or a block inside it. */
export interface CommentRecord {
  /** Comment id, `CMT-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Entity family the comment is attached to. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Block the comment is anchored to, `undefined` for the record as a whole. */
  readonly blockId: string | undefined
  /** Top-level comment this replies to; `undefined` for a root comment. */
  readonly parentId: string | undefined
  /** Author member id. */
  readonly authorId: string
  /** Markdown projection of the body. */
  readonly md: string
  /** Block tree of the body, serialized. */
  readonly blocksJson: string
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
  /** Soft-delete instant, `undefined` while live. */
  readonly deletedAt: number | undefined
}

/** Fields accepted when inserting a comment. */
export interface CommentInsert {
  readonly id: string
  readonly workspaceId: string
  readonly entityKind: string
  readonly entityId: string
  readonly blockId?: string
  readonly parentId?: string
  readonly authorId: string
  readonly md: string
  readonly blocksJson: string
  readonly createdAt: number
}

/** Comment persistence. */
export interface CommentStore {
  /**
   * Insert one comment.
   * @param record - row fields.
   */
  insert(record: CommentInsert): void
  /**
   * Read one comment, soft-deleted included.
   * @param id - comment id.
   * @returns the row, or `undefined`.
   */
  get(id: string): CommentRecord | undefined
  /**
   * List one entity's live comments in creation order.
   * @param entityKind - entity family.
   * @param entityId - entity id.
   * @returns ascending rows.
   */
  list(entityKind: string, entityId: string): readonly CommentRecord[]
  /**
   * Soft-delete one comment.
   * @param id - comment id.
   * @param at - delete instant.
   */
  softDelete(id: string, at: number): void
}

/** One watch subscription. */
export interface WatchRecord {
  readonly workspaceId: string
  readonly entityKind: string
  readonly entityId: string
  readonly memberId: string
  readonly createdAt: number
}

/** Watch persistence. */
export interface WatchStore {
  /**
   * Add one watch; a repeated subscription is ignored.
   * @param record - row fields.
   */
  add(record: WatchRecord): void
  /**
   * Remove one watch.
   * @param workspaceId - owning workspace.
   * @param entityKind - entity family.
   * @param entityId - entity id.
   * @param memberId - member id.
   * @returns whether a row was removed.
   */
  remove(workspaceId: string, entityKind: string, entityId: string, memberId: string): boolean
  /**
   * List who watches one entity.
   * @param workspaceId - owning workspace.
   * @param entityKind - entity family.
   * @param entityId - entity id.
   * @returns watcher rows.
   */
  listWatchers(workspaceId: string, entityKind: string, entityId: string): readonly WatchRecord[]
  /**
   * List what one member watches.
   * @param workspaceId - owning workspace.
   * @param memberId - member id.
   * @returns watch rows.
   */
  listForMember(workspaceId: string, memberId: string): readonly WatchRecord[]
}

/** One notification for one member. */
export interface NotificationRecord {
  /** Notification id, `NTF-<n>`. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Member the notification is for. */
  readonly memberId: string
  /** Notification kind, for example `comment.mention`. */
  readonly kind: string
  /** Entity family the notification is about. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** Cause: the comment id today, the entity id for later kinds. */
  readonly sourceId: string
  /** Member whose action caused it. */
  readonly actorId: string
  /** Minimal summary. */
  readonly payload: Readonly<Record<string, unknown>> | undefined
  /** Read instant, `undefined` while unread. */
  readonly readAt: number | undefined
  /** Creation instant. */
  readonly createdAt: number
}

/** Fields accepted when inserting a notification. */
export interface NotificationInsert {
  readonly id: string
  readonly workspaceId: string
  readonly memberId: string
  readonly kind: string
  readonly entityKind: string
  readonly entityId: string
  readonly sourceId: string
  readonly actorId: string
  readonly payload?: Readonly<Record<string, unknown>>
  readonly createdAt: number
}

/** Notification persistence. */
export interface NotificationStore {
  /**
   * Insert one notification; a repeated `(memberId, kind, sourceId)` is ignored.
   * @param record - row fields.
   * @returns whether a row was written.
   */
  insert(record: NotificationInsert): boolean
  /**
   * List one member's notifications, newest first.
   * @param memberId - member id.
   * @param options - unread filter and page size.
   * @returns rows.
   */
  list(memberId: string, options?: { readonly unreadOnly?: boolean; readonly limit?: number }): readonly NotificationRecord[]
  /**
   * Mark notifications read for one member only.
   * @param memberId - owner of the notifications.
   * @param at - read instant.
   * @param ids - specific notification ids; omit to mark every unread row.
   * @returns how many rows changed.
   */
  markRead(memberId: string, at: number, ids?: readonly string[]): number
  /**
   * Count unread notifications for one member.
   * @param memberId - member id.
   * @returns unread count.
   */
  unreadCount(memberId: string): number
}

/** One link from a Matter entity to a remote object (a GitHub issue, later a PR). */
export interface ExternalLinkRecord {
  /** Link id. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Entity family the link belongs to. */
  readonly entityKind: string
  /** Entity id inside that family. */
  readonly entityId: string
  /** External system name, for example `github`. */
  readonly provider: string
  /** Kind of remote object, for example `issue` or `pr`. */
  readonly kind: string
  /** Remote object identity (the GitHub issue number as text). */
  readonly externalId: string
  /** Web URL of the remote object, when known. */
  readonly url: string | undefined
  /** Cached remote state snapshot, opaque to the storage layer. */
  readonly state: Readonly<Record<string, unknown>> | undefined
  /** Fingerprint of the projection last pushed; used to ignore echoes. */
  readonly syncHash: string | undefined
  /** Remote-side last update instant in epoch milliseconds. */
  readonly externalUpdatedAt: number | undefined
  /** Last successful sync instant in epoch milliseconds. */
  readonly syncedAt: number
  /** Creation instant. */
  readonly createdAt: number
}

/** Fields accepted when inserting an external link. */
export interface ExternalLinkInsert {
  readonly id: string
  readonly workspaceId: string
  readonly entityKind: string
  readonly entityId: string
  readonly provider: string
  readonly kind: string
  readonly externalId: string
  readonly url?: string
  readonly state?: Readonly<Record<string, unknown>>
  readonly syncHash?: string
  readonly externalUpdatedAt?: number
  readonly syncedAt: number
  readonly createdAt: number
}

/** Fields accepted when refreshing an external link after a sync. */
export interface ExternalLinkPatch {
  readonly url?: string
  readonly state?: Readonly<Record<string, unknown>>
  readonly syncHash?: string
  readonly externalUpdatedAt?: number
  readonly syncedAt: number
}

/** External link persistence. */
export interface ExternalLinkStore {
  /**
   * Insert one link.
   * @param record - row fields.
   */
  insert(record: ExternalLinkInsert): void
  /**
   * Read the link for one Matter entity.
   * @param workspaceId - owning workspace.
   * @param entityKind - entity family.
   * @param entityId - entity id.
   * @param provider - external system name.
   * @param kind - remote object kind.
   * @returns the row, or `undefined`.
   */
  findByEntity(
    workspaceId: string,
    entityKind: string,
    entityId: string,
    provider: string,
    kind: string,
  ): ExternalLinkRecord | undefined
  /**
   * Read the link for one remote object.
   * @param workspaceId - owning workspace.
   * @param provider - external system name.
   * @param kind - remote object kind.
   * @param externalId - remote object identity.
   * @returns the row, or `undefined`.
   */
  findByExternal(
    workspaceId: string,
    provider: string,
    kind: string,
    externalId: string,
  ): ExternalLinkRecord | undefined
  /**
   * Refresh a link after a sync.
   * @param id - link id.
   * @param patch - fields to replace.
   * @returns the updated row.
   */
  update(id: string, patch: ExternalLinkPatch): ExternalLinkRecord
  /**
   * List one workspace's links for one provider and kind.
   * @param workspaceId - owning workspace.
   * @param provider - external system name.
   * @param kind - remote object kind.
   * @returns rows in creation order.
   */
  list(workspaceId: string, provider: string, kind: string): readonly ExternalLinkRecord[]
  /**
   * List every link of one Matter entity across providers and kinds.
   * @param workspaceId - owning workspace.
   * @param entityKind - entity family.
   * @param entityId - entity id.
   * @returns rows in creation order.
   */
  listForEntity(workspaceId: string, entityKind: string, entityId: string): readonly ExternalLinkRecord[]
  /** Remove every link attached to one Matter entity during a project purge. */
  deleteForEntity(workspaceId: string, entityKind: string, entityId: string): void
}
