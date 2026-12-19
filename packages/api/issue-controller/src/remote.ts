/**
 * Remote surface for work items.
 *
 * @module @matter/issue-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext } from "@matter/storage"
import type {
  CreateIssueRequest,
  GetIssueActivityRequest,
  IssueActivityPageDto,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  LinkDocumentRequest,
  SetAssigneesRequest,
  SetStatusRequest,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
} from "./dto.ts"
import type { IssueService } from "./service.ts"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** The revision the caller read is stale. */
    "issue/conflict": { readonly issueId: string; readonly rev: number }
    /** No work item carries that id in this workspace. */
    "issue/not-found": { readonly issueId: string }
    /** Closing a work item needs a deliverable link or a no-deliverable reason. */
    "issue/deliverable-required": { readonly issueId: string }
    /** The current status cannot move directly to the requested status. */
    "issue/transition-invalid": {
      readonly issueId: string
      readonly from: string
      readonly to: string
      readonly allowed: readonly string[]
    }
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
    private readonly service: IssueService,
    private readonly resolveCaller: IssueCallerResolver,
  ) {
    super(ctx, "matterIssues")
  }

  /** List work items in the caller's workspace. */
  @Remote("list")
  async list(): Promise<readonly IssueDto[]> {
    return translate(() => this.service.list({ actor: this.resolveCaller(this.ctx.invocation) }))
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
  @Remote("getActivity")
  async getActivity(request: GetIssueActivityRequest): Promise<IssueActivityPageDto> {
    return translate(() => this.service.getActivity({ actor: this.resolveCaller(this.ctx.invocation) }, request))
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
    translate(() => {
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
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
function translate<T>(run: () => T): T {
  try {
    return run()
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
  if (error instanceof StorageError) {
    if (error.code === "storage/conflict") {
      const cause = error.cause
      const detail = cause !== null && typeof cause === "object" ? cause : {}
      return new RemoteError("issue/conflict", error.message, {
        issueId: String(Reflect.get(detail, "id") ?? ""),
        rev: Number(Reflect.get(detail, "rev") ?? 0),
      })
    }
    if (error.code === "storage/not-found") {
      return new RemoteError("issue/not-found", error.message, { issueId: "" })
    }
    if (error.code === "storage/invalid-request") {
      const detail = error.cause !== null && typeof error.cause === "object" ? error.cause : {}
      const issueId = Reflect.get(detail, "issueId")
      const from = Reflect.get(detail, "from")
      const to = Reflect.get(detail, "to")
      const allowed = Reflect.get(detail, "allowed")
      if (typeof issueId === "string" && typeof from === "string" && typeof to === "string" && Array.isArray(allowed)) {
        return new RemoteError("issue/transition-invalid", error.message, {
          issueId,
          from,
          to,
          allowed: allowed.filter((entry): entry is string => typeof entry === "string"),
        })
      }
      if (Reflect.get(detail, "role") === "deliverable" && typeof issueId === "string") {
        return new RemoteError("issue/deliverable-required", error.message, { issueId })
      }
    }
    return new RemoteError("gateway/bad-request", error.message, {})
  }
  return error
}
