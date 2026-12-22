/**
 * Wire failure mapping for the team surface.
 *
 * @module @matter/team-controller/errors
 */

import { StorageError } from "@matter/storage"

/** Protocol-neutral failure returned over any Matter transport. */
export interface TeamFailure {
  readonly code: string
  readonly message: string
  readonly details: Record<string, unknown>
}

/** Authorization or governance failure raised by the team controller. */
export class TeamError extends Error {
  readonly code: "team/forbidden" | "team/not-found" | "team/conflict" | "team/invalid-request"

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   */
  constructor(code: TeamError["code"], message: string) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

/**
 * Map a team controller/domain failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function teamFailureOf(error: unknown): TeamFailure | undefined {
  if (error instanceof TeamError) return { code: error.code, message: error.message, details: {} }
  if (error instanceof StorageError) {
    if (error.code === "storage/conflict") return { code: "team/conflict", message: error.message, details: {} }
    if (error.code === "storage/not-found") return { code: "team/not-found", message: error.message, details: {} }
    if (error.code === "storage/invalid-request") return { code: "team/invalid-request", message: error.message, details: {} }
    return { code: "gateway/bad-request", message: error.message, details: {} }
  }
  return undefined
}
