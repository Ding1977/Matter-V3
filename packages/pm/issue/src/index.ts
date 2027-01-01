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
export type BotTimelineSourceKind =
  | "dsh-todo"
  | "dsh-report"
  | "dsh-bot-state"
  | "dsh-bot-ask"
  | "dsh-bot-answer"
  | "dsh-bot-wait"

/** Event names a bot timeline projection may write. */
export type BotTimelineEvent =
  | "bots/step"
  | "bots/report"
  | "bots/state"
  | "bots/ask"
  | "bots/answer"
  | "bots/wait"

/** Secondary activity states carried by `bots/state`; first-level `issue.status` stays unchanged. */
export const BOT_SECONDARY_STATES = ["working", "waiting", "needs_you", "reviewing"] as const

/** One secondary activity state of a work item. */
export type BotSecondaryState = (typeof BOT_SECONDARY_STATES)[number]

/** One answer option inside a `bots/ask` payload. */
export interface BotAskOption {
  /** Stable option key, at most 32 characters. */
  readonly key: string
  /** Display label, at most 20 characters. */
  readonly label: string
}

/** Input for one bot timeline projection write (ISS Timeline authority). */
export interface AppendBotTimelineInput {
  /** Client request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Work-item id the timeline entry belongs to. */
  readonly issueId: string
  /** Source family paired with `event` (step, report, secondary state, ask, answer or wait). */
  readonly sourceKind: BotTimelineSourceKind
  /** Source-local idempotency key (step: `{sessionId}:{writeSeq}:{index}`; report: `{workerRunId}:{terminalSeq}`; ask/answer: the `askId`; state: `{sessionId}:{stateSeq}`; wait: `{sessionId}:{waitSeq}`). Ask and answer `uid`s are scoped by issue and ask occurrence (`bots:ask:{issueId}:{askId}` and `bots:ask:{issueId}:{askId}:{n}` for later occurrences). */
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

/** Input for answering one open `bots/ask` (owner only). */
export interface AnswerAskInput {
  /** Client request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Work-item id carrying the ask. */
  readonly issueId: string
  /** Ask id written by the bot. */
  readonly askId: string
  /** Chosen option keys; single select is one key, multi select several. */
  readonly choices?: readonly string[]
  /** Free-text answer, at most 500 characters. */
  readonly text?: string
  /** Answer instant; defaults to the configured clock. */
  readonly at?: number
}

/** Result of one `answerAsk` call; the first answer that covers the latest ask for an ask id wins. */
export interface AnswerAskResult {
  /** Stored or existing `bots/answer` activity row. */
  readonly row: ActivityRow
  /** True when an answer for this ask id already existed (or this request id replayed) and was returned unchanged. */
  readonly duplicate: boolean
  /** True when this call replayed an earlier answer cached for the same `requestId` rather than finding another request's answer. */
  readonly replayed: boolean
}

/** One issue secondary state aggregated from its `bots/*` activity rows. */
export interface IssueBotState {
  /** Work-item id. */
  readonly issueId: string
  /** Work-item title. */
  readonly issueTitle: string
  /** Latest `bots/state` value, when one exists. */
  readonly state?: BotSecondaryState
  /** Instant of the latest `bots/state`; absent when no state exists. */
  readonly since?: number
  /** Latest unanswered `bots/ask`, when one exists. */
  readonly ask?: IssueBotAsk
  /** Actor id of the latest `bots/state`; when that state was written by `answerAsk` (`reason: "answer"`), the actor id of the most recent bot-written `bots/state`, or the answer writer when no bot state exists. */
  readonly actorId?: string
}

/** One unanswered `bots/ask` attached to an issue secondary state. */
export interface IssueBotAsk {
  /** Ask id. */
  readonly askId: string
  /** Question text, at most 140 characters. */
  readonly question: string
  /** Answer options, 0 to 4 entries. */
  readonly options: readonly BotAskOption[]
  /** Recommended option key, when one option is recommended. */
  readonly recommendedKey?: string
  /** True for multi-select asks. */
  readonly multi?: boolean
  /** True when free-text answers are allowed. */
  readonly askFreeText?: boolean
  /** Ask instant. */
  readonly askedAt: number
  /** Bot name or actor that asked. */
  readonly askedBy?: string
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

/** Idempotency scope for owner answers to bot asks. */
const BOT_ANSWER_SCOPE = "issue.bot-answer"

/** Maximum length of one bot timeline source id. */
const MAX_BOT_SOURCE_ID = 400

/** Maximum characters of one `bots/ask` question. */
const MAX_ASK_QUESTION = 140

/** Maximum options of one `bots/ask`. */
const MAX_ASK_OPTIONS = 4

/** Maximum characters of one `bots/ask` option key. */
const MAX_ASK_OPTION_KEY = 32

/** Maximum characters of one `bots/ask` option label. */
const MAX_ASK_OPTION_LABEL = 20

/** Maximum characters of one `bots/answer` free text. */
const MAX_ANSWER_TEXT = 500

/** Source kind paired with each bot timeline event. */
const BOT_EVENT_SOURCE_KINDS: Readonly<Record<BotTimelineEvent, BotTimelineSourceKind>> = {
  "bots/step": "dsh-todo",
  "bots/report": "dsh-report",
  "bots/state": "dsh-bot-state",
  "bots/ask": "dsh-bot-ask",
  "bots/answer": "dsh-bot-answer",
  "bots/wait": "dsh-bot-wait",
}

/** Activity uid prefix for each bot timeline event. */
const BOT_EVENT_UID_PREFIX: Readonly<Record<BotTimelineEvent, string>> = {
  "bots/step": "bots:step",
  "bots/report": "bots:report",
  "bots/state": "bots:state",
  "bots/ask": "bots:ask",
  "bots/answer": "bots:answer",
  "bots/wait": "bots:wait",
}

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
 * Append one bot timeline row (step, report, secondary state, ask, answer or
 * wait) to an issue's activity.
 *
 * The same write path the domain uses for human activity: one transaction
 * writes the `activity` row (with a derived dedupe `uid`) and one outbox row so
 * realtime subscribers refresh. `requestId` and `uid` are both idempotent:
 * replaying either returns the first row with `duplicate: true` and never
 * throws a uniqueness failure. Ask and answer `uid`s are scoped by issue and
 * ask occurrence (`bots:ask|answer:{issueId}:{askId}`, later occurrences of the
 * same ask id append `:{n}`), and prior rows are found by probing those uids
 * directly (no activity window): while the latest ask for an ask id is unanswered
 * a repeated `bots/ask` returns it as a duplicate, and once an answer covers
 * that ask a later `bots/ask` with the same ask id starts a new occurrence.
 * For `bots/answer` the answer covers only the latest ask before it: when the
 * latest ask for the ask id already has a later `bots/answer`, that answer is
 * returned unchanged with `duplicate: true`; an answer with no matching later
 * ask is also idempotent. Payloads follow the event shape rules (no forbidden
 * keys, at most 16 KiB JSON) plus the per-event field rules in
 * {@link validateBotTimelinePayload}.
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
  if (!Object.prototype.hasOwnProperty.call(BOT_EVENT_SOURCE_KINDS, input.event)) bad("event", "invalid")
  if (BOT_EVENT_SOURCE_KINDS[input.event] !== input.sourceKind) bad("event", "source-kind-mismatch")
  if (input.event === "bots/answer" && actor.kind !== "owner") {
    throw new IssueError("issue/forbidden", "only the deployment owner may write bots/answer", { actorKind: actor.kind })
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
  validateBotTimelinePayload(input.event, payload, bad)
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
    let uid: string
    if (input.event === "bots/ask" || input.event === "bots/answer") {
      const askId = String(payload["askId"])
      // Probe the per-occurrence uids directly so dedupe and answering never depend
      // on an activity window: rows are returned in sequence order.
      const askRows = botAskRowsByUid(tx, "bots:ask", issue.id, askId)
      const answerRows = botAskRowsByUid(tx, "bots:answer", issue.id, askId)
      if (input.event === "bots/ask") {
        const latestAsk = askRows.at(-1)
        if (latestAsk !== undefined && answerRows.every(row => row.seq < latestAsk.seq)) {
          tx.idempotency.put(BOT_TIMELINE_SCOPE, input.requestId, JSON.stringify(latestAsk), now)
          return { row: latestAsk, duplicate: true }
        }
        uid = botAskUid("bots:ask", issue.id, askId, askRows.length + 1)
      } else {
        const latestAsk = askRows.at(-1)
        const covering = latestAsk === undefined
          ? answerRows.at(-1)
          : answerRows.find(row => row.seq > latestAsk.seq)
        if (covering !== undefined) {
          tx.idempotency.put(BOT_TIMELINE_SCOPE, input.requestId, JSON.stringify(covering), now)
          return { row: covering, duplicate: true }
        }
        uid = botAskUid("bots:answer", issue.id, askId, answerRows.length + 1)
      }
    } else {
      uid = `${BOT_EVENT_UID_PREFIX[input.event]}:${input.sourceId}`
      const existing = tx.activity.findByUid(uid)
      if (existing !== undefined) {
        tx.idempotency.put(BOT_TIMELINE_SCOPE, input.requestId, JSON.stringify(existing), now)
        return { row: existing, duplicate: true }
      }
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
 * Answer one open `bots/ask` as the deployment owner.
 *
 * Only `actor.kind === "owner"` may answer; members and services get
 * `issue/forbidden`. The answer targets the latest `bots/ask` with this
 * `askId` on the same issue (`issue/invalid` with reason `ask-not-found` when
 * missing); prior ask and answer rows are found by probing their occurrence
 * uids directly (no activity window); an answer covers only that ask when its
 * `seq` is later than the ask's (`answer.row.seq > ask.row.seq`). When such an answer already exists
 * it is returned unchanged with `duplicate: true, replayed: false`; a retry
 * with the same `requestId` hits the idempotency cache and returns
 * `duplicate: true, replayed: true`; an answer written before
 * the latest ask does not seal it. Choices must be option keys of that ask
 * (`choices`/`unknown-option`), a single-select ask accepts at most one choice
 * unless `multi: true` (`choices`/`too-many`), and `text` is rejected when the
 * ask sets `askFreeText: false` (`text`/`free-text-not-allowed`). A new answer
 * writes `bots/answer` and then `bots/state {state: "working", by, since,
 * reason: "answer"}` so the bot resumes work; each ask occurrence writes at
 * most one state row (`bots:state:{issueId}:{askId}:answer`, later occurrences
 * append `:{n}`).
 * @param db - database handle.
 * @param actor - who is answering; must be the deployment owner.
 * @param input - issue, ask id, request id, choices and/or free text.
 * @param options - clock override.
 * @returns the stored or existing answer row and whether it was a duplicate.
 */
export function answerAsk(
  db: MatterDb,
  actor: ActorContext,
  input: AnswerAskInput,
  options: IssueOptions = {},
): AnswerAskResult {
  const bad = (field: string, reason: string): never => {
    throw new IssueError("issue/invalid", `invalid ${field}: ${reason}`, { field, reason })
  }
  if (actor.kind !== "owner") {
    throw new IssueError("issue/forbidden", "only the deployment owner may answer a bot ask", { actorKind: actor.kind })
  }
  if (typeof input.requestId !== "string" || input.requestId.trim() === "") bad("requestId", "blank")
  if (typeof input.issueId !== "string" || input.issueId.trim() === "") bad("issueId", "blank")
  if (typeof input.askId !== "string" || input.askId.trim() === "") bad("askId", "blank")
  const choices = input.choices === undefined ? undefined : normalizeAnswerChoices(input.choices, bad)
  const text = input.text === undefined ? undefined : normalizeAnswerText(input.text, bad)
  if (choices === undefined && text === undefined) bad("text", "choices-or-text-required")
  const now = input.at ?? (options.now ?? Date.now)()
  if (typeof now !== "number" || !Number.isFinite(now)) bad("at", "invalid")
  const answerPayload: Record<string, unknown> = {
    askId: input.askId,
    ...(choices === undefined ? {} : { choices }),
    ...(text === undefined ? {} : { text }),
    by: actor.actorId,
    at: now,
  }
  try {
    assertEventPayload(answerPayload)
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code
    bad("payload", code === "event/payload-forbidden-key" ? "forbidden-key" : "too-large")
  }
  return db.transaction((tx) => {
    const cached = tx.idempotency.get(BOT_ANSWER_SCOPE, input.requestId)
    if (cached !== undefined) return { row: JSON.parse(cached) as ActivityRow, duplicate: true, replayed: true }
    const issue = tx.issues.get(input.issueId)
    if (issue === undefined || issue.workspaceId !== actor.workspaceId || issue.deletedAt !== undefined) {
      throw new StorageError("storage/not-found", `no issue ${input.issueId}`, { cause: { issueId: input.issueId } })
    }
    // Probe the per-occurrence uids directly so dedupe and answering never depend
    // on an activity window: rows are returned in sequence order.
    const askRows = botAskRowsByUid(tx, "bots:ask", issue.id, input.askId)
    const askRow = askRows.at(-1)
    if (askRow === undefined) return bad("askId", "ask-not-found")
    const answerRows = botAskRowsByUid(tx, "bots:answer", issue.id, input.askId)
    const existing = answerRows.find(row => row.seq > askRow.seq)
    if (existing !== undefined) {
      // Another request answered this ask. Do not cache this outcome under requestId so a
      // retry of this same requestId also reports ask-already-answered instead of ok:true.
      return { row: existing, duplicate: true, replayed: false }
    }
    validateAnswerAgainstAsk(askRow, choices, text, bad)
    const answerGen = answerRows.length + 1
    const answerUid = botAskUid("bots:answer", issue.id, input.askId, answerGen)
    const row = tx.activity.append({
      entityKind: "issue",
      entityId: issue.id,
      event: "bots/answer",
      actorId: actor.actorId,
      at: now,
      uid: answerUid,
      payload: answerPayload,
    })
    tx.outbox.append({
      type: "bots/answer",
      entityKind: "issue",
      entityId: issue.id,
      rev: issue.rev,
      actorId: actor.actorId,
      at: now,
      payload: answerPayload,
    })
    const stateUid = answerGen <= 1
      ? `bots:state:${issue.id}:${input.askId}:answer`
      : `bots:state:${issue.id}:${input.askId}:answer:${String(answerGen)}`
    if (tx.activity.findByUid(stateUid) === undefined) {
      const statePayload = { state: "working", by: actor.actorId, since: now, reason: "answer" }
      tx.activity.append({
        entityKind: "issue",
        entityId: issue.id,
        event: "bots/state",
        actorId: actor.actorId,
        at: now,
        uid: stateUid,
        payload: statePayload,
      })
      tx.outbox.append({
        type: "bots/state",
        entityKind: "issue",
        entityId: issue.id,
        rev: issue.rev,
        actorId: actor.actorId,
        at: now,
        payload: statePayload,
      })
    }
    tx.idempotency.put(BOT_ANSWER_SCOPE, input.requestId, JSON.stringify(row), now)
    return { row, duplicate: false, replayed: false }
  })
}

/**
 * Aggregate each issue's latest secondary state and unanswered ask from its
 * `bots/*` activity rows, read-only and uncached. Rows are sorted by most
 * recent bot activity; issues without a secondary state or unanswered ask
 * (for example an issue that only carries step rows) are omitted.
 *
 * For each `askId`, only the latest `bots/ask` counts. That ask is unanswered
 * until a `bots/answer` with the same `askId` and a later `seq`
 * (`answer.seq > ask.seq`) exists on that issue; an answer written before the
 * latest ask does not seal it, and older asks sharing the same `askId` are
 * ignored once a newer ask exists. `bots/wait` is activity-stream only and
 * never contributes to this aggregation (a bot waiting externally writes
 * `bots/state(waiting)`). `actorId` is the latest `bots/state` row's actor; when
 * that state was written by `answerAsk` (`payload.reason === "answer"`), it
 * falls back to the most recent bot-written `bots/state` row's actor, or the
 * answer writer when no bot state exists. Non-finite or missing payload fields
 * are ignored rather than guessed.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param options - optional result cap, defaults to 100 and caps at 1000.
 * @returns per-issue secondary states ordered by latest bot activity, newest first.
 */
export function listBotStates(
  db: MatterDb,
  workspaceId: string,
  options: { readonly limit?: number } = {},
): readonly IssueBotState[] {
  const limit = Math.min(1000, Math.max(1, Math.floor(options.limit ?? 100)))
  return db.read((tx) => {
    const aggregated: Array<{ readonly value: IssueBotState; readonly lastSeq: number }> = []
    for (const issue of tx.issues.list(workspaceId)) {
      const rows = tx.activity.listNewest("issue", issue.id, { limit: 10_000 }).filter(row => row.event.startsWith("bots/"))
      if (rows.length === 0) continue
      const stateRows: ActivityRow[] = []
      const answerSeqsByAskId = new Map<string, number[]>()
      const latestAskByAskId = new Map<string, ActivityRow>()
      for (const row of rows) {
        if (row.event === "bots/answer") {
          const askId = payloadAskId(row)
          if (askId === undefined) continue
          const seqs = answerSeqsByAskId.get(askId) ?? []
          seqs.push(row.seq)
          answerSeqsByAskId.set(askId, seqs)
        } else if (row.event === "bots/ask") {
          const askId = payloadAskId(row)
          if (askId !== undefined && !latestAskByAskId.has(askId)) latestAskByAskId.set(askId, row)
        } else if (row.event === "bots/state") {
          stateRows.push(row)
        }
      }
      const latestState = stateRows[0]
      const state = latestState === undefined ? undefined : payloadState(latestState)
      let actorId = latestState?.actorId
      if (latestState !== undefined && payloadStateReason(latestState) === "answer") {
        const botState = stateRows.slice(1).find(row => payloadStateReason(row) !== "answer")
        if (botState !== undefined) actorId = botState.actorId
      }
      let ask: IssueBotAsk | undefined
      for (const [askId, candidate] of latestAskByAskId) {
        const parsed = payloadAsk(candidate)
        if (parsed === undefined) continue
        const answerSeqs = answerSeqsByAskId.get(askId) ?? []
        if (answerSeqs.some(seq => seq > candidate.seq)) continue
        ask = parsed
        break
      }
      if (state === undefined && ask === undefined) continue
      aggregated.push({
        value: {
          issueId: issue.id,
          issueTitle: issue.title,
          ...(state === undefined ? {} : { state: state.state, since: state.since, ...(actorId === undefined ? {} : { actorId }) }),
          ...(ask === undefined ? {} : { ask }),
        },
        lastSeq: rows[0]?.seq ?? 0,
      })
    }
    return aggregated
      .sort((left, right) => right.lastSeq - left.lastSeq)
      .slice(0, limit)
      .map(entry => entry.value)
  })
}

/**
 * Validate the payload fields owned by one bot timeline event.
 * @param event - bot timeline event name.
 * @param payload - caller payload after JSON round-trip.
 * @param bad - throws `issue/invalid` with `{field, reason}`.
 */
function validateBotTimelinePayload(
  event: BotTimelineEvent,
  payload: Readonly<Record<string, unknown>>,
  bad: (field: string, reason: string) => never,
): void {
  switch (event) {
    case "bots/step":
    case "bots/report":
      return
    case "bots/state": {
      const state = payload["state"]
      if (typeof state !== "string" || !(BOT_SECONDARY_STATES as readonly string[]).includes(state)) {
        bad("payload.state", "invalid")
      }
      if (typeof payload["by"] !== "string" || payload["by"].trim() === "") bad("payload.by", "required")
      if (typeof payload["since"] !== "number" || !Number.isFinite(payload["since"])) bad("payload.since", "invalid")
      return
    }
    case "bots/ask": {
      if (typeof payload["askId"] !== "string" || payload["askId"].trim() === "") bad("payload.askId", "required")
      if (typeof payload["askId"] === "string" && payload["askId"].length > MAX_BOT_SOURCE_ID) bad("payload.askId", "too-long")
      if (typeof payload["question"] !== "string" || payload["question"].trim() === "") bad("payload.question", "required")
      if (typeof payload["question"] === "string" && payload["question"].length > MAX_ASK_QUESTION) bad("payload.question", "too-long")
      const options = payload["options"]
      if (!Array.isArray(options)) bad("payload.options", "must-be-array")
      if (options.length > MAX_ASK_OPTIONS) bad("payload.options", "too-many")
      const seen = new Set<string>()
      for (const entry of options) {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) bad("payload.options", "must-be-object")
        const option = entry as Readonly<Record<string, unknown>>
        if (typeof option["key"] !== "string" || option["key"].trim() === "") bad("payload.options", "key-required")
        if (typeof option["key"] === "string" && option["key"].length > MAX_ASK_OPTION_KEY) bad("payload.options", "key-too-long")
        if (typeof option["label"] !== "string" || option["label"].trim() === "") bad("payload.options", "label-required")
        if (typeof option["label"] === "string" && option["label"].length > MAX_ASK_OPTION_LABEL) bad("payload.options", "label-too-long")
        if (seen.has(String(option["key"]))) bad("payload.options", "duplicate-key")
        seen.add(String(option["key"]))
      }
      const recommended = payload["recommendedKey"]
      if (recommended !== undefined) {
        if (typeof recommended !== "string" || !seen.has(recommended)) bad("payload.recommendedKey", "unknown-option")
      }
      if (payload["multi"] !== undefined && typeof payload["multi"] !== "boolean") bad("payload.multi", "must-be-boolean")
      if (payload["askFreeText"] !== undefined && typeof payload["askFreeText"] !== "boolean") bad("payload.askFreeText", "must-be-boolean")
      if (typeof payload["askedAt"] !== "number" || !Number.isFinite(payload["askedAt"])) bad("payload.askedAt", "invalid")
      return
    }
    case "bots/answer": {
      if (typeof payload["askId"] !== "string" || payload["askId"].trim() === "") bad("payload.askId", "required")
      const choices = payload["choices"]
      if (choices !== undefined && !Array.isArray(choices)) bad("payload.choices", "must-be-array")
      if (Array.isArray(choices) && choices.some(entry => typeof entry !== "string" || entry.trim() === "")) bad("payload.choices", "invalid")
      const text = payload["text"]
      if (text !== undefined && (typeof text !== "string" || text.trim() === "")) bad("payload.text", "invalid")
      if (typeof text === "string" && text.length > MAX_ANSWER_TEXT) bad("payload.text", "too-long")
      const hasChoices = Array.isArray(choices) && choices.length > 0
      if (!hasChoices && text === undefined) bad("payload.text", "choices-or-text-required")
      return
    }
    case "bots/wait": {
      if (typeof payload["waitingBy"] !== "string" || payload["waitingBy"].trim() === "") bad("payload.waitingBy", "required")
      if (typeof payload["waitingFor"] !== "string" || payload["waitingFor"].trim() === "") bad("payload.waitingFor", "required")
      if (payload["since"] !== undefined && (typeof payload["since"] !== "number" || !Number.isFinite(payload["since"]))) bad("payload.since", "invalid")
      return
    }
  }
}

/**
 * Build a per-issue, per-occurrence dedupe uid for an ask or answer row.
 * @param prefix - `bots:ask` or `bots:answer`.
 * @param issueId - owning work-item id.
 * @param askId - bot-reported ask id.
 * @param generation - 1-based occurrence of the ask id on this issue; 1 uses the base uid.
 * @returns stable activity uid.
 */
function botAskUid(prefix: "bots:ask" | "bots:answer", issueId: string, askId: string, generation: number): string {
  const base = `${prefix}:${issueId}:${askId}`
  return generation <= 1 ? base : `${base}:${String(generation)}`
}

/**
 * Read every stored ask or answer row for one ask id on one issue by probing
 * its per-occurrence uids (`bots:ask|answer:{issueId}:{askId}[:{n}]`, contiguous
 * from generation 1). Independent of the activity window; rows are returned in
 * sequence order.
 * @param tx - active transaction.
 * @param prefix - `bots:ask` or `bots:answer`.
 * @param issueId - owning work-item id.
 * @param askId - bot-reported ask id.
 * @returns matching rows ordered by sequence, oldest first.
 */
function botAskRowsByUid(
  tx: MatterTransaction,
  prefix: "bots:ask" | "bots:answer",
  issueId: string,
  askId: string,
): ActivityRow[] {
  const rows: ActivityRow[] = []
  for (let generation = 1; ; generation += 1) {
    const row = tx.activity.findByUid(botAskUid(prefix, issueId, askId, generation))
    if (row === undefined) break
    rows.push(row)
  }
  return rows.sort((left, right) => left.seq - right.seq)
}

/**
 * Validate one answer against the ask it targets (option keys, single/multi
 * count and free-text permission).
 * @param askRow - latest stored `bots/ask` row for the ask id.
 * @param choices - normalized choices, when present.
 * @param text - normalized free text, when present.
 * @param bad - throws `issue/invalid` with `{field, reason}`.
 */
function validateAnswerAgainstAsk(
  askRow: ActivityRow,
  choices: readonly string[] | undefined,
  text: string | undefined,
  bad: (field: string, reason: string) => never,
): void {
  const payload = askRow.payload
  const record = payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Readonly<Record<string, unknown>>
    : {}
  const rawOptions = Array.isArray(record["options"]) ? record["options"] : []
  const optionKeys = new Set<string>()
  for (const entry of rawOptions) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue
    const key = (entry as Readonly<Record<string, unknown>>)["key"]
    if (typeof key === "string" && key.trim() !== "") optionKeys.add(key)
  }
  if (choices !== undefined) {
    for (const choice of choices) {
      if (!optionKeys.has(choice)) bad("choices", "unknown-option")
    }
    if (record["multi"] !== true && choices.length > 1) bad("choices", "too-many")
  }
  if (text !== undefined && record["askFreeText"] === false) bad("text", "free-text-not-allowed")
}

/** Normalize and de-duplicate answer choices, keeping order. */
function normalizeAnswerChoices(raw: readonly string[], bad: (field: string, reason: string) => never): readonly string[] {
  if (!Array.isArray(raw)) bad("choices", "must-be-array")
  const seen = new Set<string>()
  const choices: string[] = []
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.trim() === "") bad("choices", "invalid")
    if (seen.has(entry)) continue
    seen.add(entry)
    choices.push(entry)
  }
  if (choices.length === 0) bad("choices", "empty")
  return choices
}

/** Validate free-text answer text. */
function normalizeAnswerText(raw: string, bad: (field: string, reason: string) => never): string {
  if (typeof raw !== "string" || raw.trim() === "") bad("text", "blank")
  const text = raw.trim()
  if (text.length > MAX_ANSWER_TEXT) bad("text", "too-long")
  return text
}

/** Read the `askId` of one stored ask or answer row, when present. */
function payloadAskId(row: ActivityRow): string | undefined {
  const payload = row.payload
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const askId = (payload as Readonly<Record<string, unknown>>)["askId"]
  return typeof askId === "string" && askId.trim() !== "" ? askId : undefined
}

/** Read the optional `reason` of one `bots/state` payload, ignoring malformed values. */
function payloadStateReason(row: ActivityRow): string | undefined {
  const payload = row.payload
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const reason = (payload as Readonly<Record<string, unknown>>)["reason"]
  return typeof reason === "string" ? reason : undefined
}

/** Read the latest `bots/state` payload, ignoring malformed values. */
function payloadState(row: ActivityRow): { readonly state: BotSecondaryState; readonly since: number } | undefined {
  const payload = row.payload
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const record = payload as Readonly<Record<string, unknown>>
  const state = record["state"]
  if (typeof state !== "string" || !(BOT_SECONDARY_STATES as readonly string[]).includes(state)) return undefined
  const since = record["since"]
  return {
    state: state as BotSecondaryState,
    since: typeof since === "number" && Number.isFinite(since) ? since : row.at,
  }
}

/** Read one `bots/ask` row's payload as an unanswered ask, ignoring malformed fields. */
function payloadAsk(row: ActivityRow): IssueBotAsk | undefined {
  const payload = row.payload
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const record = payload as Readonly<Record<string, unknown>>
  const askId = record["askId"]
  const question = record["question"]
  if (typeof askId !== "string" || askId.trim() === "" || typeof question !== "string" || question.trim() === "") return undefined
  const rawOptions = Array.isArray(record["options"]) ? record["options"] : []
  const options: BotAskOption[] = []
  for (const entry of rawOptions) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue
    const option = entry as Readonly<Record<string, unknown>>
    const key = option["key"]
    const label = option["label"]
    if (typeof key !== "string" || key.trim() === "" || typeof label !== "string" || label.trim() === "") continue
    options.push({ key, label })
  }
  const recommended = record["recommendedKey"]
  const multi = record["multi"]
  const askFreeText = record["askFreeText"]
  const askedAt = record["askedAt"]
  const askedBy = record["askedBy"]
  return {
    askId,
    question,
    options,
    ...(typeof recommended === "string" && options.some(option => option.key === recommended) ? { recommendedKey: recommended } : {}),
    ...(typeof multi === "boolean" ? { multi } : {}),
    ...(typeof askFreeText === "boolean" ? { askFreeText } : {}),
    askedAt: typeof askedAt === "number" && Number.isFinite(askedAt) ? askedAt : row.at,
    ...(typeof askedBy === "string" && askedBy.trim() !== "" ? { askedBy } : {}),
  }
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
