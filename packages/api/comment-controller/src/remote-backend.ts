/**
 * HTTP adapter for the comment backend port.
 *
 * @module @matter/comment-controller/remote-backend
 */

import type { MatterHttpClient } from "@matter/matter-http-client"
import type { CommentDto, CreateCommentRequest } from "./dto.ts"
import type { CommentBackend, CommentCaller } from "./service.ts"

/** Remote implementation of {@link CommentBackend} over HTTP. */
export class CommentRemoteBackend implements CommentBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  private call<T>(method: string, args: Record<string, unknown>): Promise<T> {
    return this.client.call<T>(`matterComments/${method}`, args)
  }

  list(_caller: CommentCaller, entityKind: string, entityId: string): Promise<readonly CommentDto[]> {
    return this.call("list", { entityKind, entityId })
  }

  create(_caller: CommentCaller, request: CreateCommentRequest): Promise<CommentDto> {
    return this.call("create", { request })
  }
}
