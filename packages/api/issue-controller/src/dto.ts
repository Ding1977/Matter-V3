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
export type BotTimelinePayload =
  | BotTimelineStepPayload
  | BotTimelineReportPayload
  | BotTimelineStatePayload
  | BotTimelineAskPayload
  | BotTimelineAnswerPayload
  | BotTimelineWaitPayload

/** Secondary activity state written by `bots/state`; first-level `issue.status` stays unchanged. */
export type BotSecondaryStateDto = "working" | "waiting" | "needs_you" | "reviewing"

/** One `bots/state` payload: the bot's secondary activity state. */
export interface BotTimelineStatePayload {
  readonly state: BotSecondaryStateDto
  readonly by: string
  readonly since: number
}

/** One answer option inside a `bots/ask` payload. */
export interface BotAskOptionDto {
  /** Stable option key, at most 32 characters. */
  readonly key: string
  /** Display label, at most 20 characters. */
  readonly label: string
}

/** One `bots/ask` payload: a bot question for the owner. */
export interface BotTimelineAskPayload {
  readonly askId: string
  readonly question: string
  /** Required array of 0 to 4 options. */
  readonly options: readonly BotAskOptionDto[]
  readonly recommendedKey?: string
  readonly multi?: boolean
  readonly askFreeText?: boolean
  readonly askedBy?: string
  /** Required finite epoch-millisecond instant. */
  readonly askedAt: number
}

/** One `bots/answer` payload: the owner's answer to an ask. */
export interface BotTimelineAnswerPayload {
  readonly askId: string
  readonly choices?: readonly string[]
  readonly text?: string
  readonly by: string
  readonly at: number
}

/** One `bots/wait` payload: who the bot waits on and for what. */
export interface BotTimelineWaitPayload {
  readonly waitingBy: string
  readonly waitingFor: string
  readonly since?: number
}

/** Request for one bot timeline projection write (step, report, state, ask, answer or wait). */
export interface AppendBotTimelineRequest {
  /** Client request id; a retry with the same id returns the first result without writing twice. */
  readonly requestId: string
  /** Work-item id the timeline entry belongs to. */
  readonly issueId: string
  /** Source family: `dsh-todo` (step), `dsh-report` (report), `dsh-bot-state`, `dsh-bot-ask`, `dsh-bot-answer`, `dsh-bot-wait`. */
  readonly sourceKind: string
  /** Source-local idempotency key (`{sessionId}:{writeSeq}:{index}`, `{workerRunId}:{terminalSeq}`, the `askId`, `{sessionId}:{stateSeq}` or `{sessionId}:{waitSeq}`). */
  readonly sourceId: string
  /** Event name paired with the source kind: `bots/step`, `bots/report`, `bots/state`, `bots/ask`, `bots/answer` (owner only) or `bots/wait`. */
  readonly event: string
  /** Acting principal id; defaults to the caller's actor id. */
  readonly actorId?: string
  /** Event instant in epoch milliseconds; defaults to the server clock. */
  readonly at?: number
  /** Structured summary payload (step, report, state, ask, answer or wait shape); forbidden keys and 16 KiB JSON limit apply. */
  readonly payload: BotTimelinePayload
}

/** Result of one bot timeline projection write. */
export interface AppendBotTimelineResultDto {
  /** Stored normalized activity item. */
  readonly item: IssueActivityItemDto
  /** True when an existing uid or cached requestId already carried the entry. */
  readonly duplicate: boolean
}

/** Request for one owner answer to a bot ask. */
export interface AnswerAskRequest {
  /** Client request id; a retry with the same id returns the first answer without writing twice. */
  readonly requestId: string
  /** Work-item id carrying the ask. */
  readonly issueId: string
  /** Ask id written by the bot. */
  readonly askId: string
  /** Chosen option keys; single select is one key, multi select several. */
  readonly choices?: readonly string[]
  /** Free-text answer, at most 500 characters. */
  readonly text?: string
}

/** Result of one owner answer; failures other than `ask-already-answered` are thrown as `issue/invalid` / `issue/forbidden`. */
export interface AnswerAskResult {
  /** True when this call recorded the answer or replayed its own earlier answer for the same `requestId`. */
  readonly ok: boolean
  /** Set when `ok` is false: another request already answered this ask. */
  readonly code?: "ask-already-answered"
  /** Answer instant in epoch milliseconds, when the ask is answered. */
  readonly answeredAt?: number
  /** True when an answer for this ask id already existed or this `requestId` replayed it; unchanged. */
  readonly duplicate?: boolean
}

/** Options for the per-issue secondary-state aggregation. */
export interface ListBotStatesRequest {
  /** Maximum issues to return; defaults to 100, capped at 1000. */
  readonly limit?: number
}

/** One issue secondary state aggregated from its `bots/*` activity rows. */
export interface IssueBotStateDto {
  /** Work-item id. */
  readonly issueId: string
  /** Work-item title. */
  readonly issueTitle: string
  /** Latest `bots/state` value, when one exists. */
  readonly state?: BotSecondaryStateDto
  /** Instant of the latest `bots/state`, when one exists. */
  readonly since?: number
  /** Latest unanswered `bots/ask`, when one exists. */
  readonly ask?: IssueBotAskDto
  /** Actor id of the latest `bots/state`; when that state was written by `answerAsk` (`reason: "answer"`), the actor of the most recent bot-written `bots/state`, or the answer writer when none exists. */
  readonly actorId?: string
}

/** One unanswered `bots/ask` attached to an issue secondary state. */
export interface IssueBotAskDto {
  /** Ask id. */
  readonly askId: string
  /** Question text, at most 140 characters. */
  readonly question: string
  /** Answer options, 0 to 4 entries. */
  readonly options: readonly BotAskOptionDto[]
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
 * Map one activity row's event name onto the normalized wire `kind` the client
 * card registry dispatches on. Everything without a dedicated card stays
 * `event` (with the original event name in `eventType`).
 * @param event - stored activity event name.
 * @returns normalized kind.
 */
export function activityKindOf(event: string): string {
  switch (event) {
    case "comment/created":
      return "comment"
    case "bots/ask":
      return "ask"
    case "bots/wait":
      return "wait"
    case "bots/worker-start":
      return "worker-start"
    case "bots/worker-finish":
      return "worker-finish"
    default:
      return "event"
  }
}

/**
 * Project one local activity row onto the normalized wire item.
 * @param row - stored activity row.
 * @param actorName - resolved actor display name, when known.
 * @param answerOf - resolves the first `bots/answer` payload for an ask id written after the ask's sequence; when absent, asks stay open.
 * @returns wire activity item.
 */
export function toIssueActivityDto(
  row: ActivityRow,
  actorName?: string,
  answerOf?: (askId: string, askSeq?: number) => BotTimelineAnswerPayload | undefined,
): IssueActivityItemDto {
  const kind = activityKindOf(row.event)
  const payload = kind === "ask" ? askCardPayload(row, answerOf) : row.payload
  return {
    id: `matter:activity:${String(row.seq)}`,
    source: "matter",
    kind,
    eventType: row.event,
    seq: row.seq,
    actorId: row.actorId,
    ...(actorName === undefined ? {} : { actorName }),
    at: row.at,
    ...(payload === undefined ? {} : { payloadJson: JSON.stringify(payload) }),
  }
}

/**
 * Fold a `bots/ask` payload into the ask-card shape the ui-matter activity
 * view model reads: `{question, steps, total, answeredCount, state, askId}`.
 * One ask counts as one answer: `total` is `1`, and `answeredCount` becomes
 * `1` with `state: "answered"` once a `bots/answer` with the same `askId` and a
 * later `seq` than this ask row exists. An answer written before this ask does
 * not seal it. Options become steps with `recommended`/`multi` flags; when
 * answered, the chosen option's step carries the chosen label in `answer`, free
 * text is appended as its own step, and the top-level `answer` field carries the
 * combined display text.
 * @param row - stored `bots/ask` activity row.
 * @param answerOf - resolves the first `bots/answer` payload for an ask id whose sequence is later than the given ask sequence.
 * @returns ask-card payload, or the original payload when it is malformed.
 */
export function askCardPayload(
  row: ActivityRow,
  answerOf?: (askId: string, askSeq?: number) => BotTimelineAnswerPayload | undefined,
): Record<string, unknown> {
  const raw = row.payload
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {}
  const payload = raw as Readonly<Record<string, unknown>>
  const question = typeof payload["question"] === "string" ? payload["question"] : ""
  if (question === "") return { ...payload }
  const recommendedKey = typeof payload["recommendedKey"] === "string" ? payload["recommendedKey"] : undefined
  const multi = payload["multi"] === true
  const rawOptions = Array.isArray(payload["options"]) ? payload["options"] : []
  const options: Array<{ readonly key?: string; readonly label: string; readonly step: Record<string, unknown> }> = []
  for (const entry of rawOptions) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue
    const option = entry as Readonly<Record<string, unknown>>
    const key = typeof option["key"] === "string" ? option["key"] : undefined
    const label = typeof option["label"] === "string" ? option["label"] : undefined
    if (label === undefined) continue
    options.push({
      ...(key === undefined ? {} : { key }),
      label,
      step: {
        question: label,
        ...(key !== undefined && key === recommendedKey ? { recommended: true } : {}),
        ...(multi ? { multi: true } : {}),
      },
    })
  }
  const askId = typeof payload["askId"] === "string" ? payload["askId"] : undefined
  const answer = askId === undefined || answerOf === undefined ? undefined : answerOf(askId, row.seq)
  const steps = options.map(option => option.step)
  const answered = answer !== undefined
  let answerText: string | undefined
  if (answered) {
    const shown: string[] = []
    for (const choice of answer.choices ?? []) {
      const match = options.find(option => option.key === choice || option.label === choice)
      if (match !== undefined) {
        match.step["answer"] = match.label
        shown.push(match.label)
      } else {
        steps.push({ question: choice, answer: choice })
        shown.push(choice)
      }
    }
    if (answer.text !== undefined && answer.text.trim() !== "") {
      steps.push({ question: answer.text, answer: answer.text })
      shown.push(answer.text)
    }
    answerText = shown.join("、")
  }
  return {
    ...payload,
    ...(askId === undefined ? {} : { askId }),
    question,
    steps,
    total: 1,
    answeredCount: answered ? 1 : 0,
    state: answered ? "answered" : "open",
    ...(answerText === undefined || answerText === "" ? {} : { answer: answerText }),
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
