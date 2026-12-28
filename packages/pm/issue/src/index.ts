/**
 * Work-item domain.
 *
 * An issue carries a readable `ISS-<n>` id, the fields the GitHub mirror needs,
 * a block-tree body with a Markdown projection, any number of assignees, and
 * document links with a role. Closing requires a delivered document or a
 * recorded reason, which turns "where did the result go" from a habit into a
 * checked precondition.
 *
 * @module @matter/issue
 */

import { exportMarkdown, type Block } from "@matter/blocks"
import { assertEventPayload } from "@matter/events"
import { parseMarkdown } from "@matter/blocks/parse-md"
import { clearIssueEdges, refreshIssueEdges } from "@matter/references"
import { assertTeamAssignable } from "@matter/team"
import {
  StorageError,
  type ActivityRow,
  type ActorContext,
  type DocumentLinkRecord,
  type IssuePatch,
  type IssuePropertyRecord,
  type IssuePropertyValue,
  type LabelRecord,
  type IssueRecord,
  type MatterDb,
  type MatterTransaction,
} from "@matter/storage"
import {
  DOCUMENT_LINK_ROLES,
  ISSUE_PRIORITIES,
  LABEL_COLORS,
  ISSUE_PROPERTY_TYPES,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  type DocumentLinkRole,
  type IssuePriority,
  type IssuePropertyType,
  type IssueStatus,
  type IssueType,
} from "@matter/vocab"

/** Mutable working copy of a storage issue patch while domain validation runs. */
type MutableIssuePatch = { -readonly [K in keyof IssuePatch]: IssuePatch[K] }

/** Clock override. */
export type Clock = () => number

/** Options shared by every work-item operation. */
export interface IssueOptions {
  /** Clock override, mainly for tests. */
  readonly now?: Clock
}

/** Stable failure codes the work-item domain raises for wire surfaces. */
export type IssueErrorCode = "issue/invalid" | "issue/forbidden"

/** Work-item domain failure with a wire-facing code (used when no storage code fits). */
export class IssueError extends Error {
  /** Stable machine-routable failure code. */
  readonly code: IssueErrorCode
  /** Structured detail fields carried beside the code. */
  readonly details: Record<string, unknown>

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   * @param details - structured detail fields.
   */
  constructor(code: IssueErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.details = details
    this.name = new.target.name
  }
}

/** Source family of one bot timeline projection write. */
export type BotTimelineSourceKind = "dsh-todo" | "dsh-report"

/** Event names a bot timeline projection may write. */
export type BotTimelineEvent = "bots/step" | "bots/report"

/** Input for one bot timeline projection write (ISS Timeline authority). */
export interface AppendBotTimelineInput {
  /** Client request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Work-item id the timeline entry belongs to. */
  readonly issueId: string
  /** Source family; `dsh-todo` writes steps and `dsh-report` writes reports. */
  readonly sourceKind: BotTimelineSourceKind
  /** Source-local idempotency key (step: `{sessionId}:{writeSeq}:{index}`; report: `{workerRunId}:{terminalSeq}`). */
  readonly sourceId: string
  /** Activity event name paired with the source kind. */
  readonly event: BotTimelineEvent
  /** Acting principal id; defaults to the caller's actor id. */
  readonly actorId?: string
  /** Event instant; defaults to the configured clock. */
  readonly at?: number
  /** Bounded structured summary payload; forbidden keys and 16 KiB limit follow the event shape rules. */
  readonly payload: Readonly<Record<string, unknown>>
}

/** Result of one bot timeline projection write. */
export interface AppendBotTimelineResult {
  /** Stored activity row. */
  readonly row: ActivityRow
  /** True when an existing uid or cached requestId already carried the entry. */
  readonly duplicate: boolean
}

/** Fields accepted when creating a work item. */
export interface CreateIssueInput {
  /** Client request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Display title. */
  readonly title: string
  /** Type, aligned with the native GitHub Issue Type. */
  readonly issueType: IssueType
  /** Project scope, when any. */
  readonly projectId?: string
  /** Team scope, when any. */
  readonly teamId?: string
  /** Parent work item, when nested. */
  readonly parentId?: string
  /** Initial status; defaults to `todo`. */
  readonly status?: IssueStatus
  /** `kind/*` label value. */
  readonly kind?: string
  /** Priority. */
  readonly priority?: IssuePriority
  /** `area/*` values. */
  readonly areas?: readonly string[]
  /** Remaining labels. */
  readonly labels?: readonly string[]
  /** Legacy free-text milestone marker; canonical new writes use milestoneId. */
  readonly milestone?: string
  /** Project-owned milestone reference; must belong to the same project. */
  readonly milestoneId?: string
  /** Start date as an ISO date. */
  readonly startDate?: string
  /** Due date as an ISO date. */
  readonly dueDate?: string
  /** Assignees to set at creation. */
  readonly assignees?: readonly string[]
  /** Initial body as Markdown; parsed before the write lands. */
  readonly md?: string
  /** Initial body as a block tree. */
  readonly blocks?: readonly Block[]
}

/** One content channel write. */
export type ContentChannel =
  | { readonly md: string; readonly blocks?: undefined }
  | { readonly blocks: readonly Block[]; readonly md?: undefined }

/** Mutable fields on a work item. */
export interface IssueFieldsPatch {
  /** New title. */
  readonly title?: string
  /** New issue type. */
  readonly issueType?: IssueType
  /** New start date; `null` clears it. */
  readonly startDate?: string | null
  /** `kind/*` value; `null` clears it. */
  readonly kind?: string | null
  /** Priority; `null` clears it. */
  readonly priority?: IssuePriority | null
  /** Replacement `area/*` values. */
  readonly areas?: readonly string[]
  /** Replacement remaining labels. */
  readonly labels?: readonly string[]
  /** Legacy milestone text; `null` clears it. */
  readonly milestone?: string | null
  /** Project milestone reference; `null` clears it. */
  readonly milestoneId?: string | null
  /** Due date; `null` clears it. */
  readonly dueDate?: string | null
  /** Project scope; `null` clears it. */
  readonly projectId?: string | null
  /** Team scope; `null` clears it. */
  readonly teamId?: string | null
  /** Parent; `null` clears it. */
  readonly parentId?: string | null
  /** Custom property values by property id; `null` clears one value. */
  readonly customFields?: Readonly<Record<string, IssuePropertyValue | null>>
}

/** Custom property definition input. */
export interface CreateIssuePropertyInput {
  /** Display name, unique per workspace. */
  readonly name: string
  /** Property type. */
  readonly type: string
  /** Ordered option labels for select and multi properties. */
  readonly options?: readonly string[]
}

/** Custom property type/options update input. */
export interface UpdateIssuePropertyInput {
  /** Property id. */
  readonly propertyId: string
  /** Replacement property type. */
  readonly type: string
  /** Ordered option labels for select and multi properties. */
  readonly options?: readonly string[]
}

/** Longest accepted title. */
const MAX_TITLE = 300

/** Idempotency scope for work-item creation. */
const CREATE_SCOPE = "issue.create"

/** Idempotency scope for bot timeline projection writes. */
const BOT_TIMELINE_SCOPE = "issue.bot-timeline"

/** Maximum length of one bot timeline source id. */
const MAX_BOT_SOURCE_ID = 400

/** Role a document must carry for the close gate to pass. */
const DELIVERY_ROLE: DocumentLinkRole = "deliverable"

/**
 * Create a work item, writing fields and body in one transaction.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - fields, assignees, and optional body.
 * @param options - clock override.
 * @returns the stored work item.
 */
export function createIssue(
  db: MatterDb,
  actor: ActorContext,
  input: CreateIssueInput,
  options: IssueOptions = {},
): IssueRecord {
  const title = requireTitle(input.title)
  const issueType = requireType(input.issueType)
  const status = input.status === undefined ? "todo" : requireStatus(input.status)
  const priority = input.priority === undefined ? undefined : requirePriority(input.priority)
  const now = (options.now ?? Date.now)()
  if (input.requestId.trim() === "") throw invalid("requestId must not be blank")
  if (input.milestoneId !== undefined && input.milestone !== undefined) throw invalid("issue accepts either milestoneId or legacy milestone, not both")
  const content = initialContent(input)

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as IssueRecord
    if (input.milestoneId !== undefined) {
      if (input.projectId === undefined) throw invalid("issue needs a project before it can join a project milestone")
      assertMilestoneJoinable(tx, actor.workspaceId, input.projectId, input.milestoneId)
    }
    assertTeamAssignable(tx, actor.workspaceId, input.teamId)

    const sequence = tx.sequences.next("issue")
    const id = `ISS-${String(sequence)}`
    tx.issues.insert({
      id,
      workspaceId: actor.workspaceId,
      title,
      status,
      issueType,
      sortKey: String(sequence).padStart(8, "0"),
      createdBy: actor.actorId,
      createdAt: now,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(priority === undefined ? {} : { priority }),
      ...(input.areas === undefined ? {} : { areas: input.areas }),
      ...(input.labels === undefined ? {} : { labels: input.labels }),
      ...(input.milestone === undefined ? {} : { milestone: input.milestone }),
      ...(input.milestoneId === undefined ? {} : { milestoneId: input.milestoneId }),
      ...(input.startDate === undefined ? {} : { startDate: input.startDate }),
      ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
      ...(content.md === undefined ? {} : { md: content.md }),
      ...(content.blocks === undefined ? {} : { blocks: content.blocks }),
    })
    if (input.assignees !== undefined) tx.issues.setAssignees(id, unique(input.assignees), now)
    // Creating subscribes the author and everyone assigned right away.
    tx.watches.add({ workspaceId: actor.workspaceId, entityKind: "issue", entityId: id, memberId: actor.actorId, createdAt: now })
    for (const memberId of input.assignees === undefined ? [] : unique(input.assignees)) {
      tx.watches.add({ workspaceId: actor.workspaceId, entityKind: "issue", entityId: id, memberId, createdAt: now })
    }
    const stored = requireIssue(tx, id)
    record(tx, actor, stored, now, "issue/created", input.requestId, { title, status, issueType })
    tx.search.upsert({ entityKind: "issue", entityId: id, title, body: stored.md ?? "" })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(stored), now)
    refreshIssueEdges(tx, stored)
    return stored
  })
}

/**
 * Update a work item's fields under a revision check.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id, revision, and patch.
 * @param options - clock override.
 * @returns the updated work item.
 */
export function updateIssue(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string; readonly baseRev: number; readonly patch: IssueFieldsPatch },
  options: IssueOptions = {},
): IssueRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.issueId)
    const patch = normalizePatch(input.patch)
    const projectChanged = patch.projectId !== undefined && (patch.projectId ?? undefined) !== current.projectId
    if (projectChanged && patch.milestoneId === undefined) patch.milestoneId = null
    if (patch.milestoneId !== undefined && patch.milestoneId !== null) {
      const nextProjectId = patch.projectId === undefined ? current.projectId : patch.projectId ?? undefined
      if (nextProjectId === undefined) throw invalid("issue needs a project before it can join a project milestone")
      assertMilestoneJoinable(tx, actor.workspaceId, nextProjectId, patch.milestoneId)
    }
    if (input.patch.customFields !== undefined) {
      applyCustomFieldPatch(tx, actor.workspaceId, input.issueId, input.patch.customFields, now)
    }
    if (patch.teamId !== undefined && patch.teamId !== null) assertTeamAssignable(tx, actor.workspaceId, patch.teamId)
    const updated = tx.issues.update(input.issueId, input.baseRev, patch, now)
    record(tx, actor, updated, now, "issue/changed", `${updated.id}:changed:${String(updated.rev)}`, {
      fields: patch,
      ...(input.patch.customFields === undefined ? {} : { customFields: Object.keys(input.patch.customFields) }),
    })
    tx.search.upsert({ entityKind: "issue", entityId: updated.id, title: updated.title, body: updated.md ?? "" })
    return updated
  })
}

/**
 * Replace a work item's body through exactly one channel.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id, content revision, and channel.
 * @param options - clock override.
 * @returns the updated work item.
 */
export function updateIssueContent(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string; readonly baseContentRev: number; readonly channel: ContentChannel },
  options: IssueOptions = {},
): IssueRecord {
  const now = (options.now ?? Date.now)()
  const content = channelContent(input.channel)
  return db.transaction(tx => {
    requireOwned(tx, actor.workspaceId, input.issueId)
    const updated = tx.issues.updateContent(input.issueId, input.baseContentRev, content, now)
    record(tx, actor, updated, now, "issue/content", `${updated.id}:content:${String(updated.contentRev)}`, {
      contentRev: updated.contentRev,
    })
    tx.search.upsert({ entityKind: "issue", entityId: updated.id, title: updated.title, body: updated.md ?? "" })
    refreshIssueEdges(tx, updated)
    return updated
  })
}

/**
 * Replace the assignee set.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id and member ids.
 * @param options - clock override.
 * @returns the assignee set after the write.
 */
export function setAssignees(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string; readonly memberIds: readonly string[] },
  options: IssueOptions = {},
): readonly string[] {
  const now = (options.now ?? Date.now)()
  const memberIds = unique(input.memberIds)
  return db.transaction(tx => {
    const issue = requireOwned(tx, actor.workspaceId, input.issueId)
    tx.issues.setAssignees(issue.id, memberIds, now)
    // Being assigned subscribes the assignee to the work item.
    for (const memberId of memberIds) {
      tx.watches.add({ workspaceId: actor.workspaceId, entityKind: "issue", entityId: issue.id, memberId, createdAt: now })
    }
    const touched = tx.issues.touch(issue.id, now)
    record(tx, actor, touched, now, "issue/assigned", `${issue.id}:assigned:${String(touched.rev)}`, { assignees: memberIds })
    return tx.issues.assignees(issue.id)
  })
}

/**
 * Link a document to a work item.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item, document, and role.
 * @param options - clock override.
 * @returns the link.
 */
export function linkDocument(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string; readonly documentId: string; readonly role: DocumentLinkRole },
  options: IssueOptions = {},
): DocumentLinkRecord {
  const now = (options.now ?? Date.now)()
  const role = requireRole(input.role)
  return db.transaction(tx => {
    const issue = requireOwned(tx, actor.workspaceId, input.issueId)
    if (tx.documents.get(input.documentId) === undefined) {
      throw new StorageError("storage/not-found", `no document ${input.documentId}`)
    }
    tx.links.add({ issueId: issue.id, documentId: input.documentId, role, createdBy: actor.actorId, createdAt: now })
    const touched = tx.issues.touch(issue.id, now)
    record(tx, actor, touched, now, "link/created", `${issue.id}:link:${input.documentId}:${role}:${String(touched.rev)}`, {
      documentId: input.documentId,
      role,
    })
    tx.activity.append({
      entityKind: "document",
      entityId: input.documentId,
      event: "document/linked",
      actorId: actor.actorId,
      at: now,
      uid: `${input.documentId}:linked:issue:${issue.id}:${role}:${String(now)}`,
      payload: { issueId: issue.id, role, targetKind: "issue" },
    })
    tx.outbox.append({
      type: "document/linked",
      entityKind: "document",
      entityId: input.documentId,
      rev: 0,
      actorId: actor.actorId,
      at: now,
      payload: { issueId: issue.id, role, targetKind: "issue" },
    })
    return { issueId: issue.id, documentId: input.documentId, role, createdBy: actor.actorId, createdAt: now }
  })
}

/**
 * Remove one document link.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item, document, and role.
 * @param options - clock override.
 * @returns whether a link was removed.
 */
export function unlinkDocument(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string; readonly documentId: string; readonly role: DocumentLinkRole },
  options: IssueOptions = {},
): boolean {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const issue = requireOwned(tx, actor.workspaceId, input.issueId)
    const removed = tx.links.remove(issue.id, input.documentId, input.role) > 0
    if (removed) {
      const touched = tx.issues.touch(issue.id, now)
      record(tx, actor, touched, now, "link/removed", `${issue.id}:unlink:${input.documentId}:${input.role}:${String(touched.rev)}`, {
        documentId: input.documentId,
        role: input.role,
      })
      tx.activity.append({
        entityKind: "document",
        entityId: input.documentId,
        event: "document/unlinked",
        actorId: actor.actorId,
        at: now,
        uid: `${input.documentId}:unlinked:issue:${issue.id}:${input.role}:${String(now)}`,
        payload: { issueId: issue.id, role: input.role, targetKind: "issue" },
      })
      tx.outbox.append({
        type: "document/unlinked",
        entityKind: "document",
        entityId: input.documentId,
        rev: 0,
        actorId: actor.actorId,
        at: now,
        payload: { issueId: issue.id, role: input.role, targetKind: "issue" },
      })
    }
    return removed
  })
}

/**
 * Change status, enforcing the close gate.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id, revision, target status, and optional no-deliverable reason.
 * @param options - clock override.
 * @returns the updated work item.
 */
export function setIssueStatus(
  db: MatterDb,
  actor: ActorContext,
  input: {
    readonly issueId: string
    readonly baseRev: number
    readonly status: IssueStatus
    readonly noDeliverableReason?: string
  },
  options: IssueOptions = {},
): IssueRecord {
  const status = requireStatus(input.status)
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.issueId)
    const links = tx.links.list(current.id)
    const reason = input.noDeliverableReason?.trim()
    if (status === "done") {
      const delivered = links.some(link => link.role === DELIVERY_ROLE)
      const existingReason = current.noDeliverableReason ?? reason
      if (!delivered && (existingReason === undefined || existingReason === "")) {
        throw new StorageError(
          "storage/invalid-request",
          `issue ${current.id} needs a ${DELIVERY_ROLE} document link or a no-deliverable reason before it can close`,
          { cause: { issueId: current.id, role: DELIVERY_ROLE } },
        )
      }
    }
    const updated = tx.issues.update(current.id, input.baseRev, {
      status,
      ...(reason === undefined ? {} : { noDeliverableReason: reason }),
    }, now)
    record(tx, actor, updated, now, "issue/status", `${updated.id}:status:${String(updated.rev)}`, {
      fields: { status: { from: current.status, to: updated.status } },
    })
    return updated
  })
}

/**
 * Move a work item to the trash.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id.
 * @param options - clock override.
 * @returns the trashed work item.
 */
export function trashIssue(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string },
  options: IssueOptions = {},
): IssueRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const issue = requireOwned(tx, actor.workspaceId, input.issueId)
    tx.issues.setDeleted(issue.id, now, now)
    tx.search.remove("issue", issue.id)
    clearIssueEdges(tx, actor.workspaceId, issue.id)
    record(tx, actor, issue, now, "issue/trashed", `${issue.id}:trashed:${String(now)}`, {})
    return requireIssue(tx, issue.id)
  })
}

/**
 * Restore a work item from the trash.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - item id.
 * @param options - clock override.
 * @returns the restored work item.
 */
export function restoreIssue(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly issueId: string },
  options: IssueOptions = {},
): IssueRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const issue = tx.issues.get(input.issueId)
    if (issue === undefined || issue.workspaceId !== actor.workspaceId) {
      throw new StorageError("storage/not-found", `no issue ${input.issueId}`)
    }
    if (issue.deletedAt === undefined) throw invalid(`issue ${issue.id} is not in the trash`)
    tx.issues.setDeleted(issue.id, null, now)
    const restored = requireIssue(tx, issue.id)
    tx.search.upsert({ entityKind: "issue", entityId: restored.id, title: restored.title, body: restored.md ?? "" })
    record(tx, actor, restored, now, "issue/restored", `${restored.id}:restored:${String(now)}`, {})
    refreshIssueEdges(tx, restored)
    return restored
  })
}

/**
 * Read one work item with its assignees and links.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param issueId - work-item id.
 * @returns the item and its relations.
 */
export function getIssue(
  db: MatterDb,
  workspaceId: string,
  issueId: string,
): { readonly issue: IssueRecord; readonly assignees: readonly string[]; readonly links: readonly DocumentLinkRecord[] } {
  return db.read(tx => {
    const issue = requireOwned(tx, workspaceId, issueId)
    return { issue, assignees: tx.issues.assignees(issue.id), links: tx.links.list(issue.id) }
  })
}

/**
 * List a workspace's live work items in creation order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @returns items.
 */
export function listIssues(
  db: MatterDb,
  workspaceId: string,
  options: { readonly projectId?: string; readonly milestoneId?: string } = {},
): readonly IssueRecord[] {
  return db.read(tx => tx.issues.list(workspaceId, options))
}

/**
 * Resolve a content channel into stored fields.
 * @param channel - requested write.
 * @returns Markdown and blocks.
 */
function channelContent(channel: ContentChannel): { md: string; blocks?: readonly Block[] } {
  if (channel.md !== undefined && channel.blocks !== undefined) {
    throw invalid("one write carries either Markdown or blocks, not both")
  }
  if (channel.blocks !== undefined) return { md: exportMarkdown(channel.blocks), blocks: channel.blocks }
  if (channel.md === undefined) throw invalid("content write is empty")
  const blocks = parseMarkdown(channel.md)
  return { md: exportMarkdown(blocks), blocks }
}

/**
 * Resolve initial body content.
 * @param input - creation input.
 * @returns Markdown and blocks.
 */
function initialContent(input: CreateIssueInput): { md?: string; blocks?: readonly Block[] } {
  if (input.md !== undefined && input.blocks !== undefined) {
    throw invalid("one write carries either Markdown or blocks, not both")
  }
  if (input.blocks !== undefined) return { md: exportMarkdown(input.blocks), blocks: input.blocks }
  if (input.md === undefined) return {}
  const blocks = parseMarkdown(input.md)
  return { md: exportMarkdown(blocks), blocks }
}

/**
 * Validate that a milestone belongs to the same workspace and project and is live.
 * @param tx - transaction handle.
 * @param workspaceId - acting workspace.
 * @param projectId - final project of the work item.
 * @param milestoneId - candidate milestone to join.
 */
function assertMilestoneJoinable(tx: MatterTransaction, workspaceId: string, projectId: string, milestoneId: string): void {
  const milestone = tx.projectMilestones.get(milestoneId)
  if (milestone === undefined || milestone.workspaceId !== workspaceId || milestone.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no milestone ${milestoneId}`)
  }
  if (milestone.projectId !== projectId) {
    throw invalid(`milestone ${milestoneId} belongs to project ${milestone.projectId}, not ${projectId}`)
  }
}

/**
 * Normalize and validate a field patch.
 * @param patch - caller patch.
 * @returns the storage patch.
 */
/**
 * List custom work-item properties for one workspace in creation order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @returns property definitions.
 */
export function listIssueProperties(db: MatterDb, workspaceId: string): readonly IssuePropertyRecord[] {
  return db.read(tx => tx.issueProperties.list(workspaceId))
}

/** Validate and normalize a property type and its option labels. */
function propertyTypeAndOptions(
  inputType: string,
  inputOptions?: readonly string[],
): { readonly type: IssuePropertyType; readonly options: readonly string[] } {
  const type: IssuePropertyType | undefined = ISSUE_PROPERTY_TYPES.find(candidate => candidate === inputType)
  if (type === undefined) throw invalid(`unknown property type ${JSON.stringify(inputType)}`)
  const propertyOptions: string[] = []
  if (type === "select" || type === "multi") {
    const seen = new Set<string>()
    for (const raw of inputOptions ?? []) {
      const label = raw.trim()
      if (label === "" || seen.has(label)) continue
      seen.add(label)
      propertyOptions.push(label)
    }
    if (propertyOptions.length === 0) throw invalid(`${type} properties need at least one option`)
  } else if ((inputOptions ?? []).length > 0) {
    throw invalid("only select and multi properties take options")
  }
  return { type, options: propertyOptions }
}

function sameOptions(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index])
}

/**
 * Create one workspace-level custom property.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - name, type and select options.
 * @param options - clock override.
 * @returns the created property.
 */
export function createIssueProperty(
  db: MatterDb,
  actor: ActorContext,
  input: CreateIssuePropertyInput,
  options: IssueOptions = {},
): IssuePropertyRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction((tx) => {
    const name = input.name.trim()
    if (name === "") throw invalid("property name must not be blank")
    if (name.length > 80) throw invalid("property name exceeds 80 characters")
    const { type, options: propertyOptions } = propertyTypeAndOptions(input.type, input.options)
    const existing = tx.issueProperties.list(actor.workspaceId)
    if (existing.some(property => property.name.toLowerCase() === name.toLowerCase())) {
      throw invalid(`property name ${JSON.stringify(name)} already exists`)
    }
    const position = tx.sequences.next("issueProperty")
    const property: IssuePropertyRecord = {
      id: `PRP-${String(position)}`,
      workspaceId: actor.workspaceId,
      name,
      type,
      options: propertyOptions,
      position,
      createdAt: now,
    }
    tx.issueProperties.insert(property)
    return property
  })
}

/**
 * Change one workspace-level custom property's type and option labels.
 * Stored values are cleared whenever the definition changes.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - property id, replacement type and options.
 * @param options - clock override.
 * @returns the updated property.
 */
export function updateIssueProperty(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateIssuePropertyInput,
  options: IssueOptions = {},
): IssuePropertyRecord {
  void options
  return db.transaction((tx) => {
    const property = tx.issueProperties.get(input.propertyId)
    if (property === undefined || property.workspaceId !== actor.workspaceId) {
      throw invalid(`unknown issue property ${JSON.stringify(input.propertyId)}`)
    }
    const { type, options: propertyOptions } = propertyTypeAndOptions(input.type, input.options)
    const changed = type !== property.type || !sameOptions(propertyOptions, property.options)
    if (!changed) return property
    if (type !== property.type || !sameOptions(propertyOptions, property.options)) {
      tx.issueProperties.clearValues(property.id)
    }
    tx.issueProperties.update(property.workspaceId, property.id, type, propertyOptions)
    return { ...property, type, options: propertyOptions }
  })
}

/**
 * Delete one workspace-level custom property and every value stored under it.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param propertyId - property to delete.
 * @param options - clock override.
 */
export function deleteIssueProperty(
  db: MatterDb,
  actor: ActorContext,
  propertyId: string,
  options: IssueOptions = {},
): void {
  void options
  db.transaction((tx) => {
    const property = tx.issueProperties.get(propertyId)
    if (property === undefined || property.workspaceId !== actor.workspaceId) {
      throw invalid(`unknown issue property ${JSON.stringify(propertyId)}`)
    }
    tx.issueProperties.remove(actor.workspaceId, propertyId)
  })
}

/** Fields accepted when creating a workspace custom label. */
export interface CreateLabelInput {
  /** Display name; unique among active labels in the workspace. */
  readonly name: string
  /** System palette color key. */
  readonly color: string
}

/** Fields accepted when recoloring a workspace custom label. */
export interface UpdateLabelInput {
  /** Label id. */
  readonly labelId: string
  /** System palette color key. */
  readonly color: string
}

/** Validate a system palette color key. */
function requireLabelColor(color: string): string {
  const known = (LABEL_COLORS as readonly string[]).includes(color)
  if (!known) throw invalid(`unknown label color ${JSON.stringify(color)}`)
  return color
}

/**
 * List custom labels of one workspace, including archived rows so historical
 * issue values keep their palette color.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @returns labels in creation order.
 */
export function listLabels(db: MatterDb, workspaceId: string): readonly LabelRecord[] {
  return db.read(tx => tx.labels.list(workspaceId))
}

/**
 * Create one workspace custom label.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - name and system palette color.
 * @param options - clock override.
 * @returns the created label.
 */
export function createLabel(
  db: MatterDb,
  actor: ActorContext,
  input: CreateLabelInput,
  options: IssueOptions = {},
): LabelRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction((tx) => {
    const name = input.name.trim()
    if (name === "") throw invalid("label name must not be blank")
    if (name.length > 40) throw invalid("label name exceeds 40 characters")
    const color = requireLabelColor(input.color)
    const active = tx.labels.list(actor.workspaceId).filter(label => label.archivedAt === undefined)
    if (active.some(label => label.name.toLowerCase() === name.toLowerCase())) {
      throw invalid(`label name ${JSON.stringify(name)} already exists`)
    }
    const position = tx.sequences.next("label")
    const label: LabelRecord = {
      id: `LBL-${String(position)}`,
      workspaceId: actor.workspaceId,
      name,
      color,
      createdAt: now,
      updatedAt: now,
    }
    tx.labels.insert(label)
    return label
  })
}

/**
 * Recolor one active workspace custom label.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - label id and system palette color.
 * @param options - clock override.
 * @returns the updated label.
 */
export function updateLabel(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateLabelInput,
  options: IssueOptions = {},
): LabelRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction((tx) => {
    const label = tx.labels.get(input.labelId)
    if (label === undefined || label.workspaceId !== actor.workspaceId || label.archivedAt !== undefined) {
      throw invalid(`unknown active label ${JSON.stringify(input.labelId)}`)
    }
    const color = requireLabelColor(input.color)
    if (color === label.color) return label
    tx.labels.updateColor(actor.workspaceId, label.id, color, now)
    return { ...label, color, updatedAt: now }
  })
}

/**
 * Archive one workspace custom label. Already stored issue/project label names
 * are kept untouched; archived rows stay readable for palette lookup.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param labelId - label to archive.
 * @param options - clock override.
 * @returns the archived label.
 */
export function archiveLabel(
  db: MatterDb,
  actor: ActorContext,
  labelId: string,
  options: IssueOptions = {},
): LabelRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction((tx) => {
    const label = tx.labels.get(labelId)
    if (label === undefined || label.workspaceId !== actor.workspaceId) {
      throw invalid(`unknown label ${JSON.stringify(labelId)}`)
    }
    if (label.archivedAt !== undefined) return label
    tx.labels.archive(actor.workspaceId, label.id, now)
    return { ...label, archivedAt: now, updatedAt: now }
  })
}

/** Validate and normalize one custom value against its property definition. */
function validateCustomValue(property: IssuePropertyRecord, value: IssuePropertyValue): IssuePropertyValue {
  switch (property.type) {
    case "text":
      if (typeof value !== "string") throw invalid(`property ${property.name} expects text`)
      return value
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(`property ${property.name} expects a number`)
      return value
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
        throw invalid(`property ${property.name} expects a YYYY-MM-DD date`)
      }
      return value
    case "select":
      if (typeof value !== "string" || !property.options.includes(value)) {
        throw invalid(`property ${property.name} expects one of its options`)
      }
      return value
    case "multi": {
      if (!Array.isArray(value) || value.some(entry => typeof entry !== "string" || !property.options.includes(entry))) {
        throw invalid(`property ${property.name} expects option labels`)
      }
      const seen = new Set<string>()
      const ordered: string[] = []
      for (const entry of value) {
        if (seen.has(entry)) continue
        seen.add(entry)
        ordered.push(entry)
      }
      return ordered
    }
    case "checkbox":
      if (typeof value !== "boolean") throw invalid(`property ${property.name} expects a boolean`)
      return value
    case "url":
      if (typeof value !== "string") throw invalid(`property ${property.name} expects a URL string`)
      return value
    case "person":
      if (typeof value !== "string") throw invalid(`property ${property.name} expects a person string`)
      return value
    case "relation":
      if (typeof value !== "string") throw invalid(`property ${property.name} expects a relation id`)
      return value
    default:
      throw invalid(`unknown property type ${JSON.stringify(property.type)}`)
  }
}

/** Validate and write one custom-field patch for an issue. */
function applyCustomFieldPatch(
  tx: MatterTransaction,
  workspaceId: string,
  issueId: string,
  patch: Readonly<Record<string, IssuePropertyValue | null>>,
  updatedAt: number,
): void {
  const cleaned: Record<string, IssuePropertyValue | null> = {}
  for (const [propertyId, raw] of Object.entries(patch)) {
    const property = tx.issueProperties.get(propertyId)
    if (property === undefined || property.workspaceId !== workspaceId) {
      throw invalid(`unknown issue property ${JSON.stringify(propertyId)}`)
    }
    cleaned[propertyId] = raw === null ? null : validateCustomValue(property, raw)
  }
  tx.issueProperties.setValues(issueId, cleaned, updatedAt)
}

function normalizePatch(patch: IssueFieldsPatch): MutableIssuePatch {
  const normalized = {
    ...(patch.title === undefined ? {} : { title: requireTitle(patch.title) }),
    ...(patch.issueType === undefined ? {} : { issueType: requireType(patch.issueType) }),
    ...(patch.startDate === undefined ? {} : { startDate: patch.startDate }),
    ...(patch.kind === undefined ? {} : { kind: patch.kind }),
    ...(patch.priority === undefined
      ? {}
      : patch.priority === null
        ? { priority: null }
        : { priority: requirePriority(patch.priority) }),
    ...(patch.areas === undefined ? {} : { areas: patch.areas }),
    ...(patch.labels === undefined ? {} : { labels: patch.labels }),
    ...(patch.milestone === undefined ? {} : { milestone: patch.milestone }),
    ...(patch.milestoneId === undefined ? {} : { milestoneId: patch.milestoneId }),
    ...(patch.dueDate === undefined ? {} : { dueDate: patch.dueDate }),
    ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
    ...(patch.teamId === undefined ? {} : { teamId: patch.teamId }),
    ...(patch.parentId === undefined ? {} : { parentId: patch.parentId }),
  }
  if (Object.keys(normalized).length === 0 && patch.customFields === undefined) throw invalid("issue update carries no fields")
  return normalized
}

/**
 * Append one bot timeline projection row (step or report) to an issue's activity.
 *
 * The same write path the domain uses for human activity: one transaction
 * writes the `activity` row (with a derived dedupe `uid`) and one outbox row so
 * realtime subscribers refresh. `requestId` and `uid` are both idempotent:
 * replaying either returns the first row with `duplicate: true` and never
 * throws a uniqueness failure. Payloads follow the event shape rules (no
 * forbidden keys, at most 16 KiB JSON).
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - issue, source identity, event name and bounded payload.
 * @param options - clock override.
 * @returns the stored row and whether it was a duplicate replay.
 */
export function appendBotTimeline(
  db: MatterDb,
  actor: ActorContext,
  input: AppendBotTimelineInput,
  options: IssueOptions = {},
): AppendBotTimelineResult {
  const bad = (field: string, reason: string): never => {
    throw new IssueError("issue/invalid", `invalid ${field}: ${reason}`, { field, reason })
  }
  if (typeof input.requestId !== "string" || input.requestId.trim() === "") bad("requestId", "blank")
  if (input.sourceKind !== "dsh-todo" && input.sourceKind !== "dsh-report") bad("sourceKind", "invalid")
  if (input.event !== "bots/step" && input.event !== "bots/report") bad("event", "invalid")
  if ((input.sourceKind === "dsh-todo") !== (input.event === "bots/step")) {
    bad("event", "source-kind-mismatch")
  }
  if (typeof input.sourceId !== "string" || input.sourceId.trim() === "" || input.sourceId.length > MAX_BOT_SOURCE_ID) {
    bad("sourceId", "invalid")
  }
  if (input.payload === null || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    bad("payload", "must-be-object")
  }
  try {
    assertEventPayload(input.payload)
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code
    bad("payload", code === "event/payload-forbidden-key" ? "forbidden-key" : "too-large")
  }
  let encoded: string | undefined
  try {
    encoded = JSON.stringify(input.payload)
  } catch {
    encoded = undefined
  }
  if (encoded === undefined) return bad("payload", "not-serializable")
  const serialized: string = encoded
  // Round-trip through JSON so the stored payload is exactly what a subscriber sees.
  const payload = JSON.parse(serialized) as Record<string, unknown>
  const uid = `${input.event === "bots/step" ? "bots:step" : "bots:report"}:${input.sourceId}`
  const now = input.at ?? (options.now ?? Date.now)()
  if (typeof now !== "number" || !Number.isFinite(now)) bad("at", "invalid")
  const actorId = input.actorId === undefined ? actor.actorId : input.actorId
  if (typeof actorId !== "string" || actorId.trim() === "") bad("actorId", "blank")
  return db.transaction((tx) => {
    const cached = tx.idempotency.get(BOT_TIMELINE_SCOPE, input.requestId)
    if (cached !== undefined) return { row: JSON.parse(cached) as ActivityRow, duplicate: true }
    const issue = tx.issues.get(input.issueId)
    if (issue === undefined || issue.workspaceId !== actor.workspaceId || issue.deletedAt !== undefined) {
      throw new StorageError("storage/not-found", `no issue ${input.issueId}`, { cause: { issueId: input.issueId } })
    }
    const existing = tx.activity.findByUid(uid)
    if (existing !== undefined) {
      tx.idempotency.put(BOT_TIMELINE_SCOPE, input.requestId, JSON.stringify(existing), now)
      return { row: existing, duplicate: true }
    }
    const row = tx.activity.append({
      entityKind: "issue",
      entityId: issue.id,
      event: input.event,
      actorId,
      at: now,
      uid,
      payload,
    })
    tx.outbox.append({
      type: input.event,
      entityKind: "issue",
      entityId: issue.id,
      rev: issue.rev,
      actorId,
      at: now,
      payload,
    })
    tx.idempotency.put(BOT_TIMELINE_SCOPE, input.requestId, JSON.stringify(row), now)
    return { row, duplicate: false }
  })
}

/**
 * Append the audit row and the outbox row for one write.
 * @param tx - transaction handle.
 * @param actor - who is writing.
 * @param issue - affected item.
 * @param at - write instant.
 * @param event - audit event name.
 * @param uid - audit dedupe token.
 * @param payload - event detail.
 */
function record(
  tx: MatterTransaction,
  actor: ActorContext,
  issue: IssueRecord,
  at: number,
  event: string,
  uid: string,
  payload: unknown,
): void {
  tx.activity.append({
    entityKind: "issue",
    entityId: issue.id,
    event,
    actorId: actor.actorId,
    at,
    uid,
    payload,
  })
  tx.outbox.append({
    type: event,
    entityKind: "issue",
    entityId: issue.id,
    rev: issue.rev,
    actorId: actor.actorId,
    at,
    payload,
  })
}

/**
 * Read a live item inside a transaction.
 * @param tx - transaction handle.
 * @param workspaceId - expected workspace.
 * @param id - item id.
 * @returns the item.
 */
function requireOwned(tx: MatterTransaction, workspaceId: string, id: string): IssueRecord {
  const issue = tx.issues.get(id)
  if (issue === undefined || issue.workspaceId !== workspaceId || issue.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no issue ${id}`)
  }
  return issue
}

/**
 * Read an item inside a transaction, trashed included.
 * @param tx - transaction handle.
 * @param id - item id.
 * @returns the item.
 */
function requireIssue(tx: MatterTransaction, id: string): IssueRecord {
  const issue = tx.issues.get(id)
  if (issue === undefined) throw new StorageError("storage/not-found", `no issue ${id}`)
  return issue
}

/**
 * De-duplicate a member list, keeping order.
 * @param members - member ids.
 * @returns unique ids.
 */
function unique(members: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const member of members) {
    if (member.trim() === "" || seen.has(member)) continue
    seen.add(member)
    out.push(member)
  }
  return out
}

/**
 * Validate and trim a title.
 * @param raw - caller title.
 * @returns the trimmed title.
 */
function requireTitle(raw: string): string {
  const title = raw.trim()
  if (title === "") throw invalid("issue title must not be blank")
  if (title.length > MAX_TITLE) throw invalid(`issue title exceeds ${String(MAX_TITLE)} characters`)
  return title
}

/**
 * Validate a status.
 * @param status - candidate status.
 * @returns the status.
 */
function requireStatus(status: string): IssueStatus {
  const match = ISSUE_STATUSES.find(candidate => candidate === status)
  if (match === undefined) throw invalid(`unknown issue status ${JSON.stringify(status)}`)
  return match
}

/**
 * Validate a type.
 * @param type - candidate type.
 * @returns the type.
 */
function requireType(type: string): IssueType {
  const match = ISSUE_TYPES.find(candidate => candidate === type)
  if (match === undefined) throw invalid(`unknown issue type ${JSON.stringify(type)}`)
  return match
}

/**
 * Validate a priority.
 * @param priority - candidate priority.
 * @returns the priority.
 */
function requirePriority(priority: string): IssuePriority {
  const match = ISSUE_PRIORITIES.find(candidate => candidate === priority)
  if (match === undefined) throw invalid(`unknown priority ${JSON.stringify(priority)}`)
  return match
}

/**
 * Validate a document link role.
 * @param role - candidate role.
 * @returns the role.
 */
function requireRole(role: string): DocumentLinkRole {
  const match = DOCUMENT_LINK_ROLES.find(candidate => candidate === role)
  if (match === undefined) throw invalid(`unknown document role ${JSON.stringify(role)}`)
  return match
}

/**
 * Build an invalid-request failure.
 * @param message - detail.
 * @returns the failure.
 */
function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}
