/**
 * Failures the block layer reports.
 *
 * The codes mirror the ones the API layer exposes: `conflict` for a stale
 * revision, and `validation/*` for content the contract cannot represent. A
 * caller branches on `code`, never on the message.
 *
 * @module @matter/blocks/errors
 */

/** Every failure the block layer can report. */
export type BlockErrorCode =
  /** A block revision, or the document revision a caller read, moved on. */
  | "conflict"
  /** The addressed block does not exist in the tree. */
  | "block/not-found"
  /** A write put block-level structure inside inline content. */
  | "validation/structural-in-inline"
  /** Markdown used a construct the parser does not accept. */
  | "validation/unsupported-markdown"
  /** One request carried two mutually exclusive content channels. */
  | "validation/ambiguous-content"
  /** A bare `@handle` did not resolve to exactly one member. */
  | "validation/unresolved-mention"
  /** The block shape itself is invalid for the requested operation. */
  | "validation/invalid-block"

/** Block failure carrying one code from {@link BlockErrorCode}. */
export class BlockError extends Error {
  /** Stable machine-routable code. */
  readonly code: BlockErrorCode

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail.
   * @param options - standard error options; `cause` may carry structured detail.
   */
  constructor(code: BlockErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "BlockError"
    this.code = code
  }
}

/**
 * Narrow a thrown value to {@link BlockError}.
 * @param error - thrown value.
 * @returns the block error, or `undefined` for any other failure.
 */
export function blockErrorOf(error: unknown): BlockError | undefined {
  return error instanceof BlockError ? error : undefined
}
