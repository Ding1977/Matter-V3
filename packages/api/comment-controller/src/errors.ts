/**
 * Wire failure mapping for the comment surface.
 *
 * @module @matter/comment-controller/errors
 */

import { BlockError } from "@matter/blocks"
import { StorageError } from "@matter/storage"

/** Protocol-neutral failure returned over any Matter transport. */
export interface CommentFailure {
  readonly code: string
  readonly message: string
  readonly details: Record<string, unknown>
}

/** Authorization or validation failure raised by the comment controller. */
export class CommentError extends Error {
  readonly code: "comment/not-found" | "comment/invalid-request"

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   */
  constructor(code: CommentError["code"], message: string) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

/**
 * Map a comment controller/domain failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function commentFailureOf(error: unknown): CommentFailure | undefined {
  if (error instanceof CommentError) return { code: error.code, message: error.message, details: {} }
  if (error instanceof BlockError) return { code: "comment/invalid-request", message: error.message, details: {} }
  if (error instanceof StorageError) {
    if (error.code === "storage/not-found") return { code: "comment/not-found", message: error.message, details: {} }
    if (error.code === "storage/conflict") return { code: "comment/invalid-request", message: error.message, details: {} }
    if (error.code === "storage/invalid-request") return { code: "comment/invalid-request", message: error.message, details: {} }
    return { code: "gateway/bad-request", message: error.message, details: {} }
  }
  return undefined
}
