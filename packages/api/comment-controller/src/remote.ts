/**
 * Remote surface for comments on work items, projects and documents.
 *
 * @module @matter/comment-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { MatterRemoteError } from "@matter/matter-http-client"
import { commentCallerOf } from "./caller.ts"
import type { CommentDto, CreateCommentRequest } from "./dto.ts"
import { commentFailureOf } from "./errors.ts"
import type { CommentBackend, CommentCaller } from "./service.ts"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** No visible entity carries that id in this workspace. */
    "comment/not-found": Record<string, never>
    /** Unknown entity kind, blank body or unparsable Markdown. */
    "comment/invalid-request": Record<string, never>
  }
}

/** Resolves who is calling, per invocation. */
export type CommentCallerResolver = (invocation: Context["invocation"]) => CommentCaller

/** Remote namespace for comments. */
export class CommentRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - comment orchestration backend.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: CommentBackend,
    private readonly resolveCaller: CommentCallerResolver = (invocation) => commentCallerOf(
      invocation,
      { kind: "owner", actorId: "owner", workspaceId: "default" },
    ),
  ) {
    super(ctx, "matterComments")
  }

  /**
   * List live comments on one entity in creation order.
   * @param entityKind - issue, project or document.
   * @param entityId - entity id inside that family.
   * @returns comments.
   */
  @Remote("list")
  async list(entityKind: string, entityId: string): Promise<readonly CommentDto[]> {
    return translate(() => this.service.list(this.resolveCaller(this.ctx.invocation), entityKind, entityId))
  }

  /**
   * Create one comment from a Markdown body.
   * @param request - request id, entity, body and optional parent.
   * @returns the created comment.
   */
  @Remote("create")
  async create(request: CreateCommentRequest): Promise<CommentDto> {
    return translate(() => this.service.create(this.resolveCaller(this.ctx.invocation), request))
  }
}

/**
 * Run one comment call and map failures to the Remote error shape.
 * @param run - backing call.
 * @returns its result.
 */
async function translate<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const mapped = commentFailureOf(error)
    if (mapped !== undefined) {
      return Promise.reject(new RemoteError(mapped.code as never, mapped.message, mapped.details as never))
    }
    if (error instanceof MatterRemoteError) {
      return Promise.reject(new RemoteError(error.code as never, error.message, (error.details ?? {}) as never))
    }
    throw error
  }
}
