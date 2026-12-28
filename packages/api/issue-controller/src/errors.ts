/**
 * Wire failure mapping for the work-item surface.
 *
 * Shared by the DSH Remote adapter and the standalone data service so both
 * transports publish the same codes and details for the same domain failure.
 *
 * @module @matter/issue-controller/errors
 */

import { IssueError } from "@matter/issue"
import { StorageError } from "@matter/storage"

/** One protocol-neutral failure returned over any Matter transport. */
export interface IssueFailure {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details: Record<string, unknown>
}

/**
 * Map a work-item domain failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function issueFailureOf(error: unknown): IssueFailure | undefined {
  if (error instanceof IssueError) {
    return { code: error.code, message: error.message, details: { ...error.details } }
  }
  if (!(error instanceof StorageError)) return undefined
  if (error.code === "storage/conflict") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    return {
      code: "issue/conflict",
      message: error.message,
      details: { issueId: String(Reflect.get(detail, "id") ?? ""), rev: Number(Reflect.get(detail, "rev") ?? 0) },
    }
  }
  if (error.code === "storage/not-found") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    const issueId = Reflect.get(detail, "issueId")
    return {
      code: "issue/not-found",
      message: error.message,
      details: { issueId: typeof issueId === "string" ? issueId : "" },
    }
  }
  if (error.code === "storage/invalid-request") {
    const cause = error.cause
    const detail = cause !== null && typeof cause === "object" ? cause : {}
    const issueId = Reflect.get(detail, "issueId")
    if (Reflect.get(detail, "role") === "deliverable" && typeof issueId === "string") {
      return { code: "issue/deliverable-required", message: error.message, details: { issueId } }
    }
  }
  return { code: "gateway/bad-request", message: error.message, details: {} }
}
