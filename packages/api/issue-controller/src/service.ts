/**
 * Work-item orchestration used by the Remote surface.
 *
 * Reads project the stored row, writes parse the serialized block channel into
 * the domain's typed channel, and the close gate is the domain's, not a second
 * copy here.
 *
 * @module @matter/issue-controller/service
 */

import { parseBlockArray } from "@matter/blocks"
import {
  answerAsk,
  appendBotTimeline,
  IssueError,
  archiveLabel,
  createIssue,
  createIssueProperty,
  createLabel,
  deleteIssueProperty,
  updateIssueProperty,
  updateLabel,
  getIssue,
  linkDocument,
  listBotStates,
  listIssueProperties,
  listIssues,
  listLabels,
  restoreIssue,
  setAssignees,
  setIssueStatus,
  trashIssue,
  unlinkDocument,
  updateIssue,
  updateIssueContent,
  type CreateIssueInput,
} from "@matter/issue"
import type { AsyncBackend } from "@matter/matter-http-client"
import { teamScopeVisible } from "@matter/team"
import { StorageError, type ActorContext, type ActivityRow, type IssueRecord, type MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  toIssueActivityDto,
  toIssueDto,
  toIssueLinkDto,
  toIssuePropertyDto,
  toLabelDto,
  type AnswerAskRequest,
  type AnswerAskResult,
  type AppendBotTimelineRequest,
  type AppendBotTimelineResultDto,
  type BotTimelineAnswerPayload,
  type IssueBotStateDto,
  type IssueExternalLinkDto,
  type CreateIssuePropertyRequest,
  type CreateLabelRequest,
  type CreateIssueRequest,
  type DeleteIssuePropertyRequest,
  type IssueDetailDto,
  type IssueSessionLinkDto,
  type IssueDto,
  type GetIssueActivityRequest,
  type IssueActivityPageDto,
  type IssueEditorDto,
  type IssueListFilters,
  type IssuePropertyDto,
  type ListBotStatesRequest,
  type LinkDocumentRequest,
  type SetAssigneesRequest,
  type SetStatusRequest,
  type DeleteLabelRequest,
  type LabelDto,
  type UpdateIssueContentRequest,
  type UpdateIssuePropertyRequest,
  type UpdateIssueRequest,
  type UpdateLabelRequest,
} from "./dto.ts"

/** The acting principal for one call. */
export interface IssueCaller {
  /** Actor context; never taken from client input. */
  readonly actor: ActorContext
  /** Workspace role, for team visibility scope; absent falls back by actor kind. */
  readonly role?: MemberRole
}

/** Work-item orchestration over one database handle. */
/** Backend port the Remote surface depends on; implemented by the local service and the HTTP adapter. */
export type IssueBackend = AsyncBackend<Pick<IssueService, keyof IssueService>>

export class IssueService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
  ) {}

  private teamVisible(caller: IssueCaller, record: IssueRecord): boolean {
    if (record.teamId === undefined) return true
    const role = caller.role ?? (caller.actor.kind === "owner" ? "owner" : "member")
    return teamScopeVisible(this.db, {
      workspaceId: record.workspaceId,
      userId: caller.actor.actorId,
      role,
    }, record.teamId)
  }

  private visibleIssue(caller: IssueCaller, record: IssueRecord): IssueRecord {
    if (!this.teamVisible(caller, record)) throw new StorageError("storage/not-found", `no issue ${record.id}`)
    return record
  }

  /**
   * Resolve the deployment owner behind a caller; the DSH Remote surface marks
   * the owner through `actor.kind === "owner"`, while the standalone server
   * resolves the owner account as a member carrying the `owner` workspace role.
   * @param caller - acting principal.
   * @returns an owner actor context, or `undefined` when the caller is not the owner.
   */
  private ownerActorOf(caller: IssueCaller): ActorContext | undefined {
    if (caller.actor.kind === "owner") return caller.actor
    if (caller.role === "owner") {
      return { kind: "owner", actorId: caller.actor.actorId, workspaceId: caller.actor.workspaceId }
    }
    return undefined
  }

  /**
   * List the caller's workspace work items, optionally narrowed to a project
   * and/or milestone by the read surface.
   * @param caller - acting principal.
   * @param options - project and milestone filters; omitted lists the whole workspace.
   * @returns items in creation order.
   */
  list(caller: IssueCaller, options: IssueListFilters = {}): readonly IssueDto[] {
    const workspaceId = caller.actor.workspaceId
    return listIssues(this.db, workspaceId, options).filter(record => this.teamVisible(caller, record)).map(record => {
      const externalLinks = this.externalLinksOf(workspaceId, record.id)
      return {
        ...this.dto(record),
        assignees: this.db.read(tx => tx.issues.assignees(record.id)),
        ...(externalLinks.length === 0 ? {} : { externalLinks }),
      }
    })
  }

  /**
   * Read one item with its assignees and links.
   * @param caller - acting principal.
   * @param issueId - work-item id.
   * @returns the item and its relations.
   */
  get(caller: IssueCaller, issueId: string): IssueDetailDto {
    const view = getIssue(this.db, caller.actor.workspaceId, issueId)
    this.visibleIssue(caller, view.issue)
    const externalLinks = this.externalLinksOf(caller.actor.workspaceId, view.issue.id)
    return {
      issue: {
        ...this.dto(view.issue),
        ...(externalLinks.length === 0 ? {} : { externalLinks }),
      },
      assignees: view.assignees,
      links: view.links.map(link => toIssueLinkDto(link)),
    }
  }

  /**
   * List worker-reported runtime sessions linked to one item.
   * @param caller - acting principal.
   * @param issueId - work-item id.
   * @returns live session links in creation order; unavailable items look missing.
   */
  getSessions(caller: IssueCaller, issueId: string): readonly IssueSessionLinkDto[] {
    const view = getIssue(this.db, caller.actor.workspaceId, issueId)
    this.visibleIssue(caller, view.issue)
    return this.db.read(tx => tx.sessionLinks.listByIssue(caller.actor.workspaceId, issueId)).map(record => ({
      issueId: record.issueId,
      sessionId: record.sessionId,
      provider: record.provider,
      workerId: record.workerId,
      handoffId: record.handoffId,
      createdAt: record.createdAt,
    }))
  }

  /**
   * Append one bot timeline projection entry (DSH todo step or worker report)
   * to an issue's activity log. The issue must exist and be visible to the
   * caller; the payload obeys the shared event shape rules (no forbidden keys,
   * at most 16 KiB JSON). `requestId` and the derived uid are idempotent.
   * @param caller - acting principal.
   * @param request - issue, source identity, event name and bounded payload.
   * @returns the stored normalized item and whether it was a duplicate replay.
   */
  appendBotTimeline(caller: IssueCaller, request: AppendBotTimelineRequest): AppendBotTimelineResultDto {
    if (caller.role === "viewer") {
      throw new IssueError("issue/forbidden", "role viewer may not write bot timeline entries", { role: "viewer" })
    }
    if (request === null || typeof request !== "object" || Array.isArray(request)) {
      throw new IssueError("issue/invalid", "invalid request: must-be-object", { field: "request", reason: "must-be-object" })
    }
    const view = getIssue(this.db, caller.actor.workspaceId, request.issueId)
    this.visibleIssue(caller, view.issue)
    // `bots/answer` is owner-only; the standalone server expresses the owner as
    // a member with the `owner` role, so resolve the actor before the domain check.
    const actor = request.event === "bots/answer"
      ? this.ownerActorOf(caller) ?? caller.actor
      : caller.actor
    const result = appendBotTimeline(this.db, actor, {
      requestId: request.requestId,
      issueId: request.issueId,
      sourceKind: request.sourceKind as never,
      sourceId: request.sourceId,
      event: request.event as never,
      ...(request.actorId === undefined ? {} : { actorId: request.actorId }),
      ...(request.at === undefined ? {} : { at: request.at }),
      payload: request.payload as unknown as Readonly<Record<string, unknown>>,
    }, this.options())
    return {
      item: toIssueActivityDto(
        result.row,
        undefined,
        request.event === "bots/ask" ? this.answerLookup(request.issueId) : undefined,
      ),
      duplicate: result.duplicate,
    }
  }

  /**
   * Answer one open `bots/ask` as the deployment owner. Non-owner callers get
   * `issue/forbidden`; an answer that already exists for the ask id from another
   * request is returned as `ask-already-answered` without overwriting it; a
   * retry with the same `requestId` replays the first answer as
   * `{ok:true, duplicate:true}`.
   * @param caller - acting principal; must be the deployment owner.
   * @param request - issue, ask id, request id and the chosen keys and/or text.
   * @returns the answer instant and whether the ask had already been answered.
   */
  answerAsk(caller: IssueCaller, request: AnswerAskRequest): AnswerAskResult {
    const owner = this.ownerActorOf(caller)
    if (owner === undefined) {
      throw new IssueError("issue/forbidden", "only the deployment owner may answer a bot ask", { actorKind: caller.actor.kind })
    }
    if (request === null || typeof request !== "object" || Array.isArray(request)) {
      throw new IssueError("issue/invalid", "invalid request: must-be-object", { field: "request", reason: "must-be-object" })
    }
    const view = getIssue(this.db, owner.workspaceId, request.issueId)
    this.visibleIssue(caller, view.issue)
    const result = answerAsk(this.db, owner, {
      requestId: request.requestId,
      issueId: request.issueId,
      askId: request.askId,
      ...(request.choices === undefined ? {} : { choices: request.choices }),
      ...(request.text === undefined ? {} : { text: request.text }),
    }, this.options())
    if (result.duplicate && result.replayed) {
      return { ok: true, answeredAt: result.row.at, duplicate: true }
    }
    if (result.duplicate) {
      return { ok: false, code: "ask-already-answered", answeredAt: result.row.at, duplicate: true }
    }
    return { ok: true, answeredAt: result.row.at, duplicate: false }
  }

  /**
   * Aggregate each visible issue's latest secondary state and unanswered ask
   * from its `bots/*` activity rows, most recent bot activity first.
   * @param caller - acting principal.
   * @param request - optional result cap, defaults to 100.
   * @returns per-issue secondary states visible to the caller.
   */
  listBotStates(caller: IssueCaller, request: ListBotStatesRequest = {}): readonly IssueBotStateDto[] {
    const limit = Math.min(1000, Math.max(1, Math.floor(request.limit ?? 100)))
    const workspaceId = caller.actor.workspaceId
    const visible = new Set(listIssues(this.db, workspaceId)
      .filter(record => this.teamVisible(caller, record))
      .map(record => record.id))
    return listBotStates(this.db, workspaceId, { limit: 1000 })
      .filter(record => visible.has(record.issueId))
      .slice(0, limit)
  }

  /**
   * Build an ask-id to answer lookup for one issue's activity projection.
   * Answers are indexed with their sequence so only a `bots/answer` later than
   * the ask it answers (`answer.seq > ask.seq`) seals that ask.
   * @param issueId - work-item id.
   * @returns resolver returning the first stored `bots/answer` payload after the given ask sequence.
   */
  private answerLookup(issueId: string): (askId: string, askSeq?: number) => BotTimelineAnswerPayload | undefined {
    const answers = new Map<string, Array<{ readonly seq: number; readonly payload: BotTimelineAnswerPayload }>>()
    this.db.read((tx) => {
      // Newest 10,000 rows, re-ordered ascending so answer.seq > ask.seq checks stay aligned.
      for (const row of [...tx.activity.listNewest("issue", issueId, { limit: 10_000 })].reverse()) {
        if (row.event !== "bots/answer") continue
        const payload = answerPayloadOf(row)
        if (payload === undefined) continue
        const entries = answers.get(payload.askId) ?? []
        entries.push({ seq: row.seq, payload })
        answers.set(payload.askId, entries)
      }
    })
    return (askId, askSeq = 0) => answers.get(askId)?.find(entry => entry.seq > askSeq)?.payload
  }

  /**
   * Read one issue's local activity newest first; external source adapters add
   * normalized items without changing this pagination contract.
   * @param caller - acting principal.
   * @param request - issue, page size and exclusive sequence cursor.
   * @returns newest-first page plus the next older cursor.
   */
  getActivity(caller: IssueCaller, request: GetIssueActivityRequest): IssueActivityPageDto {
    getIssue(this.db, caller.actor.workspaceId, request.issueId)
    const limit = Math.min(100, Math.max(1, Math.floor(request.limit ?? 20)))
    const rows = this.db.read(tx => tx.activity.list("issue", request.issueId, 1000))
      .filter(row => request.beforeSeq === undefined || row.seq < request.beforeSeq)
    const pageRows = rows.slice(Math.max(0, rows.length - limit))
    const oldest = pageRows[0]
    const hasOlder = rows.length > pageRows.length
    const names = this.resolveNames(pageRows.map(row => row.actorId))
    const answers = new Map<string, Array<{ readonly seq: number; readonly payload: BotTimelineAnswerPayload }>>()
    for (const row of rows) {
      if (row.event !== "bots/answer") continue
      const payload = answerPayloadOf(row)
      if (payload === undefined) continue
      const entries = answers.get(payload.askId) ?? []
      entries.push({ seq: row.seq, payload })
      answers.set(payload.askId, entries)
    }
    const answerOf = (askId: string, askSeq = 0): BotTimelineAnswerPayload | undefined =>
      answers.get(askId)?.find(entry => entry.seq > askSeq)?.payload
    return {
      items: [...pageRows].reverse().map(row => toIssueActivityDto(row, names.get(row.actorId), answerOf)),
      ...(hasOlder && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
    }
  }

  /**
   * Resolve actor ids to account display names in one read transaction.
   * @param actorIds - principal ids.
   * @returns id to name map for known accounts.
   */
  private resolveNames(actorIds: readonly string[]): Map<string, string> {
    const out = new Map<string, string>()
    const unique = [...new Set(actorIds)].filter(id => id !== ""
      && id !== "owner" && id !== "sync" && id !== "system" && !id.startsWith("dsh:"))
    if (unique.length === 0) return out
    this.db.read((tx) => {
      for (const id of unique) {
        const user = tx.users.get(id)
        if (user !== undefined && user.name.trim() !== "") out.set(id, user.name)
      }
    })
    return out
  }

  /**
   * External links of one issue, in creation order.
   * @param workspaceId - owning workspace.
   * @param issueId - work-item id.
   * @returns provider, kind, external id and url.
   */
  private externalLinksOf(workspaceId: string, issueId: string): readonly IssueExternalLinkDto[] {
    return this.db.read((tx) => tx.externalLinks.listForEntity(
      workspaceId,
      "issue",
      issueId,
    )).map((link) => ({
      provider: link.provider,
      kind: link.kind,
      externalId: link.externalId,
      ...(link.url === undefined ? {} : { url: link.url }),
    }))
  }

  /**
   * Read one item for the rich editor.
   * @param caller - acting principal.
   * @param issueId - work-item id.
   * @returns Markdown, serialized blocks, and the content revision.
   */
  getForEditor(caller: IssueCaller, issueId: string): IssueEditorDto {
    const view = getIssue(this.db, caller.actor.workspaceId, issueId)
    this.visibleIssue(caller, view.issue)
    return editorOf(view.issue)
  }

  /**
   * Create a work item, writing fields and body together.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the created item.
   */
  create(caller: IssueCaller, request: CreateIssueRequest): IssueDto {
    const input: CreateIssueInput = {
      requestId: request.requestId,
      title: request.title,
      issueType: request.issueType as CreateIssueInput["issueType"],
      ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
      ...(request.teamId === undefined ? {} : { teamId: request.teamId }),
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.priority === undefined ? {} : { priority: request.priority as never }),
      ...(request.areas === undefined ? {} : { areas: request.areas }),
      ...(request.labels === undefined ? {} : { labels: request.labels }),
      ...(request.milestone === undefined ? {} : { milestone: request.milestone }),
      ...(request.milestoneId === undefined ? {} : { milestoneId: request.milestoneId }),
      ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
      ...(request.dueDate === undefined ? {} : { dueDate: request.dueDate }),
      ...(request.assignees === undefined ? {} : { assignees: request.assignees }),
      ...(request.md === undefined ? {} : { md: request.md }),
      ...(request.blocksJson === undefined ? {} : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }),
    }
    return this.dto(createIssue(this.db, caller.actor, input, this.options()))
  }

  /**
   * Update fields.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated item.
   */
  update(caller: IssueCaller, request: UpdateIssueRequest): IssueDto {
    return this.dto(updateIssue(this.db, caller.actor, {
      issueId: request.issueId,
      baseRev: request.baseRev,
      patch: {
        ...(request.patch.title === undefined ? {} : { title: request.patch.title }),
        ...(request.patch.issueType === undefined ? {} : { issueType: request.patch.issueType as never }),
        ...(request.patch.startDate === undefined ? {} : { startDate: request.patch.startDate }),
        ...(request.patch.kind === undefined ? {} : { kind: request.patch.kind }),
        ...(request.patch.priority === undefined ? {} : { priority: request.patch.priority as never }),
        ...(request.patch.areas === undefined ? {} : { areas: request.patch.areas }),
        ...(request.patch.labels === undefined ? {} : { labels: request.patch.labels }),
        ...(request.patch.milestone === undefined ? {} : { milestone: request.patch.milestone }),
        ...(request.patch.milestoneId === undefined ? {} : { milestoneId: request.patch.milestoneId }),
        ...(request.patch.dueDate === undefined ? {} : { dueDate: request.patch.dueDate }),
        ...(request.patch.projectId === undefined ? {} : { projectId: request.patch.projectId }),
        ...(request.patch.teamId === undefined ? {} : { teamId: request.patch.teamId }),
        ...(request.patch.parentId === undefined ? {} : { parentId: request.patch.parentId }),
        ...(request.patch.customFields === undefined ? {} : { customFields: request.patch.customFields }),
      },
    }, this.options()))
  }

  /**
   * Write the body through exactly one channel.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated item.
   */
  updateContent(caller: IssueCaller, request: UpdateIssueContentRequest): IssueDto {
    requireOneChannel(request.md, request.blocksJson)
    const channel = request.blocksJson === undefined
      ? { md: requireMd(request.md) }
      : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }
    return this.dto(updateIssueContent(this.db, caller.actor, {
      issueId: request.issueId,
      baseContentRev: request.baseContentRev,
      channel,
    }, this.options()))
  }

  /**
   * Replace the assignee set.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns assignee member ids after the write.
   */
  setAssignees(caller: IssueCaller, request: SetAssigneesRequest): readonly string[] {
    return setAssignees(this.db, caller.actor, { issueId: request.issueId, memberIds: request.memberIds }, this.options())
  }

  /**
   * Change status, enforcing the close gate.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated item.
   */
  setStatus(caller: IssueCaller, request: SetStatusRequest): IssueDto {
    return this.dto(setIssueStatus(this.db, caller.actor, {
      issueId: request.issueId,
      baseRev: request.baseRev,
      status: request.status as never,
      ...(request.noDeliverableReason === undefined ? {} : { noDeliverableReason: request.noDeliverableReason }),
    }, this.options()))
  }

  /**
   * Link a document.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the created link.
   */
  linkDocument(caller: IssueCaller, request: LinkDocumentRequest): void {
    linkDocument(this.db, caller.actor, {
      issueId: request.issueId,
      documentId: request.documentId,
      role: request.role as never,
    }, this.options())
  }

  /**
   * Remove a document link.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns whether a link was removed.
   */
  unlinkDocument(caller: IssueCaller, request: LinkDocumentRequest): boolean {
    return unlinkDocument(this.db, caller.actor, {
      issueId: request.issueId,
      documentId: request.documentId,
      role: request.role as never,
    }, this.options())
  }

  /**
   * Move an item to the trash.
   * @param caller - acting principal.
   * @param issueId - work-item id.
   * @returns the trashed item.
   */
  trash(caller: IssueCaller, issueId: string): IssueDto {
    return this.dto(trashIssue(this.db, caller.actor, { issueId }, this.options()))
  }

  /**
   * Restore an item from the trash.
   * @param caller - acting principal.
   * @param issueId - work-item id.
   * @returns the restored item.
   */
  restore(caller: IssueCaller, issueId: string): IssueDto {
    return this.dto(restoreIssue(this.db, caller.actor, { issueId }, this.options()))
  }

  /**
   * List workspace custom work-item properties in creation order.
   * @param caller - acting principal.
   * @returns custom property definitions.
   */
  listProperties(caller: IssueCaller): readonly IssuePropertyDto[] {
    return listIssueProperties(this.db, caller.actor.workspaceId).map(record => toIssuePropertyDto(record))
  }

  /**
   * Create one workspace custom work-item property.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the created property.
   */
  createProperty(caller: IssueCaller, request: CreateIssuePropertyRequest): IssuePropertyDto {
    return toIssuePropertyDto(createIssueProperty(this.db, caller.actor, {
      name: request.name,
      type: request.type,
      ...(request.options === undefined ? {} : { options: request.options }),
    }, this.options()))
  }

  /**
   * Update one workspace custom work-item property's type and options.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated property.
   */
  updateProperty(caller: IssueCaller, request: UpdateIssuePropertyRequest): IssuePropertyDto {
    return toIssuePropertyDto(updateIssueProperty(this.db, caller.actor, {
      propertyId: request.propertyId,
      type: request.type,
      ...(request.options === undefined ? {} : { options: request.options }),
    }, this.options()))
  }

  /**
   * Delete one workspace custom work-item property and its stored values.
   * @param caller - acting principal.
   * @param request - wire request.
   */
  deleteProperty(caller: IssueCaller, request: DeleteIssuePropertyRequest): void {
    deleteIssueProperty(this.db, caller.actor, request.propertyId, this.options())
  }

  /**
   * List workspace custom labels in creation order, including archived rows.
   * @param caller - acting principal.
   * @returns custom labels.
   */
  listLabels(caller: IssueCaller): readonly LabelDto[] {
    return listLabels(this.db, caller.actor.workspaceId).map(toLabelDto)
  }

  /**
   * Create one workspace custom label.
   * @param caller - acting principal.
   * @param request - label name and system palette color.
   * @returns the created label.
   */
  createLabel(caller: IssueCaller, request: CreateLabelRequest): LabelDto {
    return toLabelDto(createLabel(this.db, caller.actor, { name: request.name, color: request.color }, this.options()))
  }

  /**
   * Recolor one active workspace custom label.
   * @param caller - acting principal.
   * @param request - label id and color.
   * @returns the updated label.
   */
  updateLabel(caller: IssueCaller, request: UpdateLabelRequest): LabelDto {
    return toLabelDto(updateLabel(this.db, caller.actor, { labelId: request.labelId, color: request.color }, this.options()))
  }

  /**
   * Archive one workspace custom label; existing issue values stay intact.
   * @param caller - acting principal.
   * @param request - label id.
   * @returns the archived label.
   */
  deleteLabel(caller: IssueCaller, request: DeleteLabelRequest): LabelDto {
    return toLabelDto(archiveLabel(this.db, caller.actor, request.labelId, this.options()))
  }

  /** Project one stored issue with its custom property values. */
  private dto(record: IssueRecord): IssueDto {
    const values = this.db.read(tx => tx.issueProperties.values(record.id))
    return {
      ...toIssueDto(record),
      ...(Object.keys(values).length === 0 ? {} : { customFields: values }),
    }
  }

  /**
   * Build domain options.
   * @returns options with the configured clock.
   */
  private options(): { readonly now?: () => number } {
    return this.now === undefined ? {} : { now: this.now }
  }
}

/**
 * Project an item onto the editor wire shape.
 * @param record - stored item.
 * @returns editor payload.
 */
function editorOf(record: IssueRecord): IssueEditorDto {
  return {
    id: record.id,
    md: record.md ?? "",
    blocksJson: JSON.stringify(record.blocks ?? []),
    contentRev: record.contentRev,
  }
}

/**
 * Require exactly one content channel.
 * @param md - Markdown channel, when present.
 * @param blocksJson - serialized block channel, when present.
 */
function requireOneChannel(md: string | undefined, blocksJson: string | undefined): void {
  if (md !== undefined && blocksJson !== undefined) {
    throw new StorageError("storage/invalid-request", "one write carries either Markdown or blocks, not both")
  }
  if (md === undefined && blocksJson === undefined) {
    throw new StorageError("storage/invalid-request", "content write is empty")
  }
}

/**
 * Require a Markdown channel value.
 * @param md - caller value.
 * @returns the Markdown text.
 */
function requireMd(md: string | undefined): string {
  if (md === undefined) throw new Error("one content channel is required")
  return md
}

/**
 * Read one stored `bots/answer` row's payload as the typed answer shape.
 * @param row - stored activity row with event `bots/answer`.
 * @returns answer payload, or `undefined` when malformed.
 */
function answerPayloadOf(row: ActivityRow): BotTimelineAnswerPayload | undefined {
  const raw = row.payload
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const payload = raw as Readonly<Record<string, unknown>>
  const askId = payload["askId"]
  if (typeof askId !== "string" || askId.trim() === "") return undefined
  const rawChoices = payload["choices"]
  const choices = Array.isArray(rawChoices) ? rawChoices.filter((entry): entry is string => typeof entry === "string") : undefined
  const text = typeof payload["text"] === "string" ? payload["text"] : undefined
  const by = typeof payload["by"] === "string" ? payload["by"] : row.actorId
  const at = typeof payload["at"] === "number" && Number.isFinite(payload["at"]) ? payload["at"] : row.at
  return {
    askId,
    ...(choices === undefined ? {} : { choices }),
    ...(text === undefined ? {} : { text }),
    by,
    at,
  }
}
