/**
 * Remote surface for work items.
 *
 * @module @matter/issue-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext } from "@matter/storage"
import type {
  AnswerAskRequest,
  AnswerAskResult,
  AppendBotTimelineRequest,
  AppendBotTimelineResultDto,
  CreateIssuePropertyRequest,
  CreateIssueRequest,
  CreateLabelRequest,
  DeleteIssuePropertyRequest,
  DeleteLabelRequest,
  GetIssueActivityRequest,
  IssueActivityItemDto,
  IssueActivityPageDto,
  IssueBotStateDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueListFilters,
  IssueSessionLinkDto,
  IssuePropertyDto,
  LabelDto,
  LinkDocumentRequest,
  ListBotStatesRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssuePropertyRequest,
  UpdateIssueRequest,
  UpdateLabelRequest,
} from "./dto.ts"
import type { IssueBackend } from "./service.ts"
import { issueFailureOf } from "./errors.ts"
import { MatterRemoteError } from "@matter/matter-http-client"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** The revision the caller read is stale. */
    "issue/conflict": { readonly issueId: string; readonly rev: number }
    /** No work item carries that id in this workspace. */
    "issue/not-found": { readonly issueId: string }
    /** Closing a work item needs a deliverable link or a no-deliverable reason. */
    "issue/deliverable-required": { readonly issueId: string }
    /** A bot timeline write carried malformed fields, a forbidden payload key or an oversized payload. */
    "issue/invalid": { readonly field?: string; readonly reason?: string }
    /** The caller's role may not write bot timeline entries. */
    "issue/forbidden": { readonly role?: string }
  }
}

/** Resolves who is calling. P3 always answers the deployment owner. */
export type IssueCallerResolver = (invocation: Context["invocation"]) => ActorContext

/** Remote namespace for work items. */
export class IssueRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - orchestration behind the surface.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: IssueBackend,
    private readonly resolveCaller: IssueCallerResolver,
  ) {
    super(ctx, "matterIssues")
  }

  /**
   * List work items in the caller's workspace, optionally filtered by project
   * and/or milestone.
   * @param options - optional project/milestone filter.
   * @returns work items in creation order.
   */
  @Remote("list")
  async list(options?: IssueListFilters): Promise<readonly IssueDto[]> {
    return translate(() => this.service.list({ actor: this.resolveCaller(this.ctx.invocation) }, options ?? {}))
  }

  /**
   * Read one item with its relations.
   * @param issueId - work-item id.
   * @returns the item and its relations.
   */
  @Remote("get")
  async get(issueId: string): Promise<IssueDetailDto> {
    return translate(() => this.service.get({ actor: this.resolveCaller(this.ctx.invocation) }, issueId))
  }

  /**
   * Read one item for the rich editor.
   * @param issueId - work-item id.
   * @returns Markdown, serialized blocks, and the content revision.
   */
  /**
   * List runtime sessions reported by Agent Channel workers for this item.
   * @param issueId - work-item id.
   * @returns session links in creation order.
   */
  @Remote("getSessions")
  async getSessions(issueId: string): Promise<readonly IssueSessionLinkDto[]> {
    return translate(() => this.service.getSessions({ actor: this.resolveCaller(this.ctx.invocation) }, issueId))
  }

  /**
   * Append one bot timeline projection entry (DSH todo step or worker report)
   * as an `activity` row; `requestId` and uid are idempotent.
   * @param request - issue, source identity, event name and bounded payload.
   * @returns the stored normalized item and whether it was a duplicate replay.
   */
  @Remote("appendBotTimeline")
  async appendBotTimeline(request: AppendBotTimelineRequest): Promise<AppendBotTimelineResultDto> {
    return translate(() => this.service.appendBotTimeline({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Read one issue's normalized activity page, newest first.
   * @param request - issue, page size and exclusive sequence cursor.
   * @returns newest-first page plus the next older cursor.
   */
  @Remote("getActivity")
  async getActivity(request: GetIssueActivityRequest): Promise<IssueActivityPageDto> {
    return translate(() => this.service.getActivity({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Answer one open `bots/ask` as the deployment owner; the first answer that
   * covers the latest ask wins, a later attempt from another request returns
   * `ask-already-answered`, and a retry with the same `requestId` returns
   * `{ok:true, duplicate:true}`.
   * @param request - issue, ask id, request id and the chosen keys and/or text.
   * @returns the answer instant and whether the ask had already been answered.
   */
  @Remote("answerAsk")
  async answerAsk(request: AnswerAskRequest): Promise<AnswerAskResult> {
    return translate(() => this.service.answerAsk({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Aggregate each issue's latest secondary state and unanswered ask from its
   * `bots/*` activity rows, most recent bot activity first.
   * @param request - optional result cap, defaults to 100.
   * @returns per-issue secondary states visible to the caller.
   */
  @Remote("listBotStates")
  async listBotStates(request?: ListBotStatesRequest): Promise<readonly IssueBotStateDto[]> {
    return translate(() => this.service.listBotStates({ actor: this.resolveCaller(this.ctx.invocation) }, request ?? {}))
  }

  @Remote("getForEditor")
  async getForEditor(issueId: string): Promise<IssueEditorDto> {
    return translate(() => this.service.getForEditor({ actor: this.resolveCaller(this.ctx.invocation) }, issueId))
  }

  /**
   * Create an item.
   * @param request - wire request.
   * @returns the created item.
   */
  @Remote("create")
  async create(request: CreateIssueRequest): Promise<IssueDto> {
    return translate(() => this.service.create({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update fields.
   * @param request - wire request.
   * @returns the updated item.
   */
  @Remote("update")
  async update(request: UpdateIssueRequest): Promise<IssueDto> {
    return translate(() => this.service.update({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Write the body.
   * @param request - wire request.
   * @returns the updated item.
   */
  @Remote("updateContent")
  async updateContent(request: UpdateIssueContentRequest): Promise<IssueDto> {
    return translate(() => this.service.updateContent({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Replace the assignee set.
   * @param request - wire request.
   * @returns assignee member ids.
   */
  @Remote("setAssignees")
  async setAssignees(request: SetAssigneesRequest): Promise<readonly string[]> {
    return translate(() => this.service.setAssignees({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Change status.
   * @param request - wire request.
   * @returns the updated item.
   */
  @Remote("setStatus")
  async setStatus(request: SetStatusRequest): Promise<IssueDto> {
    return translate(() => this.service.setStatus({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Link a document.
   * @param request - wire request.
   */
  @Remote("linkDocument")
  async linkDocument(request: LinkDocumentRequest): Promise<void> {
    return translate(() => {
      this.service.linkDocument({ actor: this.resolveCaller(this.ctx.invocation) }, request)
    })
  }

  /**
   * Remove a document link.
   * @param request - wire request.
   * @returns whether a link was removed.
   */
  @Remote("unlinkDocument")
  async unlinkDocument(request: LinkDocumentRequest): Promise<boolean> {
    return translate(() => this.service.unlinkDocument({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Move an item to the trash.
   * @param issueId - work-item id.
   * @returns the trashed item.
   */
  @Remote("trash")
  async trash(issueId: string): Promise<IssueDto> {
    return translate(() => this.service.trash({ actor: this.resolveCaller(this.ctx.invocation) }, issueId))
  }

  /**
   * Restore an item from the trash.
   * @param issueId - work-item id.
   * @returns the restored item.
   */
  @Remote("restore")
  async restore(issueId: string): Promise<IssueDto> {
    return translate(() => this.service.restore({ actor: this.resolveCaller(this.ctx.invocation) }, issueId))
  }

  /** List custom work-item properties in creation order. */
  @Remote("listProperties")
  async listProperties(): Promise<readonly IssuePropertyDto[]> {
    return translate(() => this.service.listProperties({ actor: this.resolveCaller(this.ctx.invocation) }))
  }

  /**
   * Create one custom work-item property.
   * @param request - wire request.
   * @returns the created property.
   */
  @Remote("createProperty")
  async createProperty(request: CreateIssuePropertyRequest): Promise<IssuePropertyDto> {
    return translate(() => this.service.createProperty({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update one custom work-item property's type and options.
   * @param request - wire request.
   * @returns the updated property.
   */
  @Remote("updateProperty")
  async updateProperty(request: UpdateIssuePropertyRequest): Promise<IssuePropertyDto> {
    return translate(() => this.service.updateProperty({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Delete one custom work-item property.
   * @param request - wire request.
   */
  @Remote("deleteProperty")
  async deleteProperty(request: DeleteIssuePropertyRequest): Promise<void> {
    return translate(() => {
      this.service.deleteProperty({ actor: this.resolveCaller(this.ctx.invocation) }, request)
    })
  }

  /** List workspace custom labels in creation order, including archived rows. */
  @Remote("listLabels")
  async listLabels(): Promise<readonly LabelDto[]> {
    return translate(() => this.service.listLabels({ actor: this.resolveCaller(this.ctx.invocation) }))
  }

  /**
   * Create one workspace custom label.
   * @param request - label name and system palette color.
   * @returns the created label.
   */
  @Remote("createLabel")
  async createLabel(request: CreateLabelRequest): Promise<LabelDto> {
    return translate(() => this.service.createLabel({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Recolor one active workspace custom label.
   * @param request - label id and color.
   * @returns the updated label.
   */
  @Remote("updateLabel")
  async updateLabel(request: UpdateLabelRequest): Promise<LabelDto> {
    return translate(() => this.service.updateLabel({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Archive one workspace custom label; existing issue values stay intact.
   * @param request - label id.
   * @returns the archived label.
   */
  @Remote("deleteLabel")
  async deleteLabel(request: DeleteLabelRequest): Promise<LabelDto> {
    return translate(() => this.service.deleteLabel({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw remoteErrorOf(error)
  }
}

/**
 * Map a domain failure onto one Remote code.
 * @param error - thrown value.
 * @returns the Remote failure.
 */
function remoteErrorOf(error: unknown): unknown {
  if (error instanceof MatterRemoteError) {
    return new RemoteError(error.code as never, error.message, (error.details ?? {}) as never)
  }
  const failure = issueFailureOf(error)
  if (failure === undefined) return error
  return new RemoteError(failure.code as never, failure.message, failure.details as never)
}
