/**
 * Wire shapes for work items.
 *
 * The contract carries the Markdown projection and JSON-safe scalars only. The
 * block tree crosses the boundary as serialized text on the editor-only call, so
 * no method that serves agents or external HTTP can return structure.
 *
 * @module @matter/issue-controller/dto
 */

import type { ActivityRow, DocumentLinkRecord, IssuePropertyRecord, IssueRecord, LabelRecord } from "@matter/storage"

/** One work item as list and detail reads expose it. */
export interface IssueDto {
  /** Work-item id. */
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
  /** Legacy free-text milestone marker, when present. */
  readonly milestone?: string
  /** Project-owned milestone reference, when linked. */
  readonly milestoneId?: string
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
  /** External system links (for example the mirrored GitHub issue); reads fill this. */
  readonly externalLinks?: readonly IssueExternalLinkDto[]
  /** Values of workspace custom properties, keyed by property id. */
  readonly customFields?: Readonly<Record<string, IssueCustomValue>>
}

/** Optional list filters on the issue read surface. */
export interface IssueListFilters {
  /** Only items belonging to this project. */
  readonly projectId?: string
  /** Only items linked to this project-owned milestone. */
  readonly milestoneId?: string
}

/** One stored custom property value; type depends on the property definition. */
export type IssueCustomValue = string | number | boolean | readonly string[]

/** Supported custom property types. */
export type IssuePropertyType = "text" | "number" | "date" | "select" | "multi" | "checkbox" | "url" | "person" | "relation"

/** One workspace-level custom property definition. */
export interface IssuePropertyDto {
  /** Property id, `PRP-<n>`. */
  readonly id: string
  /** Display name, unique per workspace. */
  readonly name: string
  /** Property type. */
  readonly type: IssuePropertyType
  /** Ordered option labels for select and multi properties. */
  readonly options: readonly string[]
  /** Creation instant. */
  readonly createdAt: number
}

/** Create one custom property on the wire. */
export interface CreateIssuePropertyRequest {
  /** Display name, unique per workspace. */
  readonly name: string
  /** Property type. */
  readonly type: IssuePropertyType
  /** Ordered option labels for select and multi properties. */
  readonly options?: readonly string[]
}

/** Update one custom property's type and options on the wire. */
export interface UpdateIssuePropertyRequest {
  /** Property to update. */
  readonly propertyId: string
  /** Replacement property type. */
  readonly type: IssuePropertyType
  /** Ordered option labels for select and multi properties. */
  readonly options?: readonly string[]
}

/** Delete one custom property on the wire. */
export interface DeleteIssuePropertyRequest {
  /** Property to delete. */
  readonly propertyId: string
}

/** One workspace custom label as the wire exposes it. */
export interface LabelDto {
  /** Label id, `LBL-<n>`. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** System palette color key. */
  readonly color: string
  /** True once removed from selectable labels; existing issue values stay. */
  readonly archived: boolean
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** Create one workspace custom label. */
export interface CreateLabelRequest {
  /** Display name, unique among active labels in the workspace. */
  readonly name: string
  /** System palette color key. */
  readonly color: string
}

/** Recolor one active workspace custom label. */
export interface UpdateLabelRequest {
  /** Label to recolor. */
  readonly labelId: string
  /** System palette color key. */
  readonly color: string
}

/** Archive one workspace custom label (historical issue values are kept). */
export interface DeleteLabelRequest {
  /** Label to archive. */
  readonly labelId: string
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
  /** Resolved actor display name when the source can resolve it. */
  readonly actorName?: string
  /** Activity instant in epoch milliseconds. */
  readonly at: number
  /** Serialized detail payload; JSON text keeps arbitrary event fields across Typert. */
  readonly payloadJson?: string
}

/** One evidence reference inside a bot report payload. */
export interface BotTimelineEvidenceDto {
  /** Evidence family (`file`, `command`, `url`, `pr` or `dispatch`). */
  readonly kind: string
  /** Evidence reference (path, URL, command or id). */
  readonly ref: string
  /** Optional bounded note. */
  readonly note?: string
}

/** One external link inside a bot report payload. */
export interface BotTimelineLinkDto {
  /** Link family (`pr`, `url`, `file`, `dsp` or `dispatch`). */
  readonly kind: string
  /** Link value (URL or native key). */
  readonly value: string
}

/** Progress counter for one step batch. */
export interface BotTimelineProgressDto {
  readonly done: number
  readonly total: number
}

/** One DSH todo step projection payload. */
export interface BotTimelineStepPayload {
  readonly sourceKind: "dsh-todo"
  readonly sourceId: string
  readonly content: string
  readonly status: "pending" | "active" | "done" | "blocked"
  readonly sessionId: string
  readonly workerRunId?: string
  readonly turn?: number
  readonly seq: number
  readonly index: number
  readonly at: number
  readonly progress?: BotTimelineProgressDto
}

/** One worker terminal report projection payload. */
export interface BotTimelineReportPayload {
  readonly sourceKind: "dsh-report"
  readonly sourceId: string
  readonly summary: string
  readonly status: "succeeded" | "failed" | "canceled"
  readonly evidence?: readonly BotTimelineEvidenceDto[]
  readonly links?: readonly BotTimelineLinkDto[]
  readonly sessionId?: string
  readonly workerRunId: string
  readonly handoffId?: string
  readonly at: number
  readonly progress?: readonly string[]
  readonly uncertainties?: readonly string[]
  readonly userActions?: readonly string[]
}

/** Structured summary payload carried by a bot timeline projection write. */
export type BotTimelinePayload = BotTimelineStepPayload | BotTimelineReportPayload

/** Request for one bot timeline projection write (step or report). */
export interface AppendBotTimelineRequest {
  /** Client request id; a retry with the same id returns the first result without writing twice. */
  readonly requestId: string
  /** Work-item id the timeline entry belongs to. */
  readonly issueId: string
  /** Source family: `dsh-todo` writes a step, `dsh-report` writes a worker report. */
  readonly sourceKind: string
  /** Source-local idempotency key (`{sessionId}:{writeSeq}:{index}` or `{workerRunId}:{terminalSeq}`). */
  readonly sourceId: string
  /** Event name: `bots/step` with `dsh-todo`, `bots/report` with `dsh-report`. */
  readonly event: string
  /** Acting principal id; defaults to the caller's actor id. */
  readonly actorId?: string
  /** Event instant in epoch milliseconds; defaults to the server clock. */
  readonly at?: number
  /** Structured summary payload (step or report shape); forbidden keys and 16 KiB JSON limit apply. */
  readonly payload: BotTimelinePayload
}

/** Result of one bot timeline projection write. */
export interface AppendBotTimelineResultDto {
  /** Stored normalized activity item. */
  readonly item: IssueActivityItemDto
  /** True when an existing uid or cached requestId already carried the entry. */
  readonly duplicate: boolean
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

/**
 * Project one local activity row onto the normalized wire item.
 * @param row - stored activity row.
 * @param actorName - resolved actor display name, when known.
 * @returns wire activity item.
 */
export function toIssueActivityDto(row: ActivityRow, actorName?: string): IssueActivityItemDto {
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

/** Detail read: the item plus its relations. */
/** One runtime session linked to this work item through an Agent Channel handoff. */
export interface IssueSessionLinkDto {
  readonly issueId: string
  readonly sessionId: string
  readonly provider: string
  readonly workerId: string
  readonly handoffId: string
  readonly createdAt: number
}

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
  /** Team scope. */
  readonly teamId?: string
  /** `kind/*` value. */
  readonly kind?: string
  /** Priority value. */
  readonly priority?: string
  /** `area/*` values. */
  readonly areas?: readonly string[]
  /** Remaining labels. */
  readonly labels?: readonly string[]
  /** Legacy free-text milestone marker. */
  readonly milestone?: string
  /** Project-owned milestone reference. */
  readonly milestoneId?: string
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
    /** New legacy milestone marker. */
    readonly milestone?: string | null
    /** New project milestone reference; `null` clears it. */
    readonly milestoneId?: string | null
    /** New due date. */
    readonly dueDate?: string | null
    /** New project scope. */
    readonly projectId?: string | null
    /** New team scope; `null` clears it. */
    readonly teamId?: string | null
    /** New parent. */
    readonly parentId?: string | null
    /** Custom property values keyed by property id; `null` clears one value. */
    readonly customFields?: Readonly<Record<string, IssueCustomValue | null>>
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
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    title: record.title,
    status: record.status,
    issueType: record.issueType,
    areas: record.areas,
    labels: record.labels,
    rev: record.rev,
    contentRev: record.contentRev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.projectId === undefined ? {} : { projectId: record.projectId }),
    ...(record.teamId === undefined ? {} : { teamId: record.teamId }),
    ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
    ...(record.kind === undefined ? {} : { kind: record.kind }),
    ...(record.priority === undefined ? {} : { priority: record.priority }),
    ...(record.milestone === undefined ? {} : { milestone: record.milestone }),
    ...(record.milestoneId === undefined ? {} : { milestoneId: record.milestoneId }),
    ...(record.startDate === undefined ? {} : { startDate: record.startDate }),
    ...(record.dueDate === undefined ? {} : { dueDate: record.dueDate }),
    ...(record.noDeliverableReason === undefined ? {} : { noDeliverableReason: record.noDeliverableReason }),
    ...(record.md === undefined ? {} : { md: record.md }),
    ...(record.deletedAt === undefined ? {} : { deletedAt: record.deletedAt }),
  }
}

/**
 * Project one stored custom property onto the wire shape.
 * @param record - stored property.
 * @returns the wire value.
 */
export function toIssuePropertyDto(record: IssuePropertyRecord): IssuePropertyDto {
  return {
    id: record.id,
    name: record.name,
    type: record.type as IssuePropertyType,
    options: record.options,
    createdAt: record.createdAt,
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

/**
 * Project one stored custom label onto the wire shape.
 * @param record - stored label.
 * @returns the wire value.
 */
export function toLabelDto(record: LabelRecord): LabelDto {
  return {
    id: record.id,
    name: record.name,
    color: record.color,
    archived: record.archivedAt !== undefined,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}
