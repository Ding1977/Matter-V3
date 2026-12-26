/**
 * Wire shapes for comments.
 *
 * The list and create calls carry the Markdown projection only; the block tree
 * stays server-side.
 *
 * @module @matter/comment-controller/dto
 */

/** One comment as the client receives it. */
export interface CommentDto {
  readonly id: string
  readonly entityKind: string
  readonly entityId: string
  readonly parentId?: string
  readonly authorId: string
  readonly authorName?: string
  readonly md: string
  readonly createdAt: number
}

/** Create one comment on a work item, project or document. */
export interface CreateCommentRequest {
  readonly requestId: string
  /** "issue" | "project" | "document" */
  readonly entityKind: string
  readonly entityId: string
  /** Markdown body; leading/trailing whitespace trimmed; blank rejected. */
  readonly md: string
  readonly parentId?: string
}
