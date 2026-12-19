/**
 * Wire shapes for work items.
 *
 * The contract carries the Markdown projection and JSON-safe scalars only. The
 * block tree crosses the boundary as serialized text on the editor-only call, so
 * no method that serves agents or external HTTP can return structure.
 *
 * @module @matter/issue-controller/dto
 */

import type { ActivityRow, DocumentLinkRecord, IssueRecord } from "@matter/storage"
import { ISSUE_STATUS_ACTIONS, ISSUE_STATUS_TRANSITIONS, issueStatusOf, type IssueAction, type IssueStatus } from "@matter/vocab"

/** One work item as list and detail reads expose it. */
export interface IssueDto {
  /** Work-item id. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Project scope, when any. */
  readonly projectId?: string
  /** Parent work item, when nested. */
  readonly parentId?: string
  /** Display title. */
  readonly title: string
  /** Status. */
  readonly status: string
  /** Type. */
  readonly issueType: string
  /** `kind/*` value, when set. */
  readonly kind?: string
  /** Priority, when set. */
  readonly priority?: string
  /** `area/*` values. */
  readonly areas: readonly string[]
  /** Remaining labels. */
  readonly labels: readonly string[]
  /** Milestone, when set. */
  readonly milestone?: string
  /** Start date, when set. */
  readonly startDate?: string
  /** Due date, when set. */
  readonly dueDate?: string
  /** Assignee member ids (present on list reads for row avatars). */
  readonly assignees?: readonly string[]
  /** Recorded reason for closing without a deliverable. */
  readonly noDeliverableReason?: string
  /** Markdown projection. */
  readonly md?: string
  /** Metadata revision. */
  readonly rev: number
  /** Content revision. */
  readonly contentRev: number
  /** Soft-delete instant, when trashed. */
  readonly deletedAt?: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
  /** Derived statuses the current status may move to next; never stored. */
  readonly allowedTransitions?: readonly IssueStatus[]
  /** Derived workflow actions available in the current status; never stored. */
  readonly actions?: readonly IssueAction[]
  /** External system links (for example the mirrored GitHub issue); reads fill this. */
  readonly externalLinks?: readonly IssueExternalLinkDto[]
}

/** One external system link as the client receives it. */
export interface IssueExternalLinkDto {
  /** External system name, for example `github`. */
  readonly provider: string
  /** Remote object kind, for example `issue`. */
  readonly kind: string
  /** Remote object identity (the GitHub issue number as text). */
  readonly externalId: string
  /** Web URL of the remote object, when known. */
  readonly url?: string
}

/** One document link as the client receives it. */
export interface IssueLinkDto {
  /** Document id. */
  readonly documentId: string
  /** Role the document plays. */
  readonly role: string
}

/** One normalized activity entry; source and kind are open so future adapters register more. */
export interface IssueActivityItemDto {
  /** Stable per-source item id. */
  readonly id: string
  /** Owning source, for example `matter`; external sources keep their own identity. */
  readonly source: string
  /** Normalized item kind, for example `event`, `comment`, `session`, `pull-request`. */
  readonly kind: string
  /** Source event name for `event` items; diagnostics and registry lookup only. */
  readonly eventType: string
  /** Source-local sequence for stable within-source ordering, when one exists. */
  readonly seq: number
  /** Acting principal id as recorded by the source. */
  readonly actorId: string
  /** Activity instant in epoch milliseconds. */
  readonly at: number
  /** Serialized detail payload; JSON text keeps arbitrary event fields across Typert. */
  readonly payloadJson?: string
}

/** Request for one issue's activity page. */
export interface GetIssueActivityRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Maximum items in this page; defaults to 20, capped at 100. */
  readonly limit?: number
  /** Exclusive source sequence cursor for older items. */
  readonly beforeSeq?: number
}

/** One newest-first activity page. */
export interface IssueActivityPageDto {
  /** Items newest first. */
  readonly items: readonly IssueActivityItemDto[]
  /** Cursor for the next older page; absent when no older item remains. */
  readonly nextBeforeSeq?: number
}

/** Project one local activity row onto the normalized wire item. */
export function toIssueActivityDto(row: ActivityRow): IssueActivityItemDto {
  return {
    id: `matter:activity:${String(row.seq)}`,
    source: "matter",
    kind: "event",
    eventType: row.event,
    seq: row.seq,
    actorId: row.actorId,
    at: row.at,
    ...(row.payload === undefined ? {} : { payloadJson: JSON.stringify(row.payload) }),
  }
}

/** Detail read: the item plus its relations. */
export interface IssueDetailDto {
  /** The item. */
  readonly issue: IssueDto
  /** Assignee member ids in assignment order. */
  readonly assignees: readonly string[]
  /** Document links. */
  readonly links: readonly IssueLinkDto[]
}

/** Editor-only read: the Markdown projection and the serialized block tree. */
export interface IssueEditorDto {
  /** Document id. */
  readonly id: string
  /** Canonical Markdown. */
  readonly md: string
  /** Serialized block tree; parse with `@matter/blocks`. */
  readonly blocksJson: string
  /** Content revision to send back with an edit. */
  readonly contentRev: number
}

/** Create request on the wire. */
export interface CreateIssueRequest {
  /** Client request id. */
  readonly requestId: string
  /** Display title. */
  readonly title: string
  /** Type value from the shared vocabulary. */
  readonly issueType: string
  /** Project scope. */
  readonly projectId?: string
  /** `kind/*` value. */
  readonly kind?: string
  /** Priority value. */
  readonly priority?: string
  /** `area/*` values. */
  readonly areas?: readonly string[]
  /** Remaining labels. */
  readonly labels?: readonly string[]
  /** Milestone. */
  readonly milestone?: string
  /** Start date as an ISO date. */
  readonly startDate?: string
  /** Due date. */
  readonly dueDate?: string
  /** Assignees at creation. */
  readonly assignees?: readonly string[]
  /** Initial body as Markdown. */
  readonly md?: string
  /** Initial body as serialized blocks. */
  readonly blocksJson?: string
}

/** Field update on the wire. */
export interface UpdateIssueRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change. */
  readonly patch: {
    /** New title. */
    readonly title?: string
    /** New issue type. */
    readonly issueType?: string
    /** New start date; `null` clears it. */
    readonly startDate?: string | null
    /** New kind. */
    readonly kind?: string | null
    /** New priority. */
    readonly priority?: string | null
    /** Replacement areas. */
    readonly areas?: readonly string[]
    /** Replacement labels. */
    readonly labels?: readonly string[]
    /** New milestone. */
    readonly milestone?: string | null
    /** New due date. */
    readonly dueDate?: string | null
    /** New project scope. */
    readonly projectId?: string | null
    /** New parent. */
    readonly parentId?: string | null
  }
}

/** Body write on the wire; exactly one channel. */
export interface UpdateIssueContentRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Content revision the caller read. */
  readonly baseContentRev: number
  /** Markdown channel. */
  readonly md?: string
  /** Serialized block channel. */
  readonly blocksJson?: string
}

/** Assignee replacement on the wire. */
export interface SetAssigneesRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Member ids; the empty list clears them. */
  readonly memberIds: readonly string[]
}

/** Status change on the wire. */
export interface SetStatusRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Target status. */
  readonly status: string
  /** Reason recorded when closing without a deliverable. */
  readonly noDeliverableReason?: string
}

/** Link request on the wire. */
export interface LinkDocumentRequest {
  /** Work-item id. */
  readonly issueId: string
  /** Document id. */
  readonly documentId: string
  /** Role from the shared vocabulary. */
  readonly role: string
}

/**
 * Project one stored item onto the wire shape.
 * @param record - stored item.
 * @returns the wire value.
 */
export function toIssueDto(record: IssueRecord): IssueDto {
  const status = issueStatusOf(record.status) ?? "backlog"
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    title: record.title,
    status: record.status,
    allowedTransitions: [...ISSUE_STATUS_TRANSITIONS[status]],
    actions: [...ISSUE_STATUS_ACTIONS[status]],
    issueType: record.issueType,
    areas: record.areas,
    labels: record.labels,
    rev: record.rev,
    contentRev: record.contentRev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.projectId === undefined ? {} : { projectId: record.projectId }),
    ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
    ...(record.kind === undefined ? {} : { kind: record.kind }),
    ...(record.priority === undefined ? {} : { priority: record.priority }),
    ...(record.milestone === undefined ? {} : { milestone: record.milestone }),
    ...(record.startDate === undefined ? {} : { startDate: record.startDate }),
    ...(record.dueDate === undefined ? {} : { dueDate: record.dueDate }),
    ...(record.noDeliverableReason === undefined ? {} : { noDeliverableReason: record.noDeliverableReason }),
    ...(record.md === undefined ? {} : { md: record.md }),
    ...(record.deletedAt === undefined ? {} : { deletedAt: record.deletedAt }),
  }
}

/**
 * Project one stored link onto the wire shape.
 * @param record - stored link.
 * @returns the wire value.
 */
export function toIssueLinkDto(record: DocumentLinkRecord): IssueLinkDto {
  return { documentId: record.documentId, role: record.role }
}
