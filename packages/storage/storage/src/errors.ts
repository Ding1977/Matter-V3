/**
 * Stable failure codes for Matter's storage layer.
 *
 * Codes are the routing surface: callers and clients branch on `error.code`,
 * never on the message text. The set stays closed so a new failure is a
 * deliberate contract change rather than a string that happens to appear.
 *
 * @module @matter/storage/errors
 */

/** Every failure the storage layer can report. */
export type StorageErrorCode =
  /** A write carried a stale `rev`, `contentRev`, or `blockRev`. */
  | "storage/conflict"
  /** The addressed row does not exist or is soft-deleted. */
  | "storage/not-found"
  /** The database file belongs to another application. */
  | "storage/foreign-database"
  /** The stored physical layout version is newer than this build understands. */
  | "storage/version-mismatch"
  /** A transaction callback returned a promise, which would break single-connection isolation. */
  | "storage/transaction-async"
  /** The handle was used after `close()`. */
  | "storage/closed"
  /** A request field was missing or malformed before any write. */
  | "storage/invalid-request"
  /** The online backup could not be written or verified. */
  | "storage/backup-failed"
  /** A stored row did not match its declared column types. */
  | "storage/corrupt"
  /** The document hierarchy was removed; non-null parent moves are rejected. */
  | "document/tree-removed"

/** Storage failure carrying one code from {@link StorageErrorCode}. */
export class StorageError extends Error {
  /** Stable machine-routable failure code; route on this, never parse the message. */
  readonly code: StorageErrorCode

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   * @param options - standard error options, typically `{ cause }`.
   */
  constructor(code: StorageErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = new.target.name
  }
}

/**
 * Narrow a thrown value to {@link StorageError}.
 * @param error - thrown value.
 * @returns the storage error, or `undefined` for any other failure.
 */
export function storageErrorOf(error: unknown): StorageError | undefined {
  return error instanceof StorageError ? error : undefined
}

/**
 * Reject a transaction result that is a promise.
 *
 * `node:sqlite` drives one connection synchronously. An `await` inside a
 * transaction yields the event loop, so another request's statements join the
 * same uncommitted transaction and two entities' writes commit together. The
 * type signature already forbids it; this guard catches the JavaScript caller
 * that never read the types.
 * @param value - whatever the transaction callback returned.
 * @returns the value unchanged when it is not a thenable.
 * @throws StorageError `storage/transaction-async` for a thenable.
 */
export function assertSynchronous<T>(value: T): T {
  if (value !== null && typeof value === "object" && "then" in value) {
    throw new StorageError(
      "storage/transaction-async",
      "a storage transaction must run synchronously; do awaited work before or after it",
    )
  }
  return value
}
