/**
 * Wire failure mapping for the identity surface.
 *
 * Shared by the DSH Remote adapter and the standalone data service so both
 * transports publish the same codes for the same failure.
 *
 * @module @matter/identity-controller/errors
 */

import { StorageError } from "@matter/storage"

/** Protocol-neutral failure returned over any Matter transport. */
export interface IdentityFailure {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details: Record<string, unknown>
}

/** Raised for identity API authorization and validation failures. */
export class IdentityError extends Error {
  /** Stable machine-routable failure code. */
  readonly code: "identity/forbidden" | "identity/not-found" | "identity/conflict" | "identity/invalid-request"

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   */
  constructor(
    code: IdentityError["code"],
    message: string,
  ) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

/**
 * Map an identity service failure onto one wire failure.
 * @param error - thrown value.
 * @returns the mapped failure, or `undefined` for an unrecognized value.
 */
export function identityFailureOf(error: unknown): IdentityFailure | undefined {
  if (error instanceof IdentityError) {
    return { code: error.code, message: error.message, details: {} }
  }
  if (error instanceof StorageError) {
    if (error.code === "storage/conflict") return { code: "identity/conflict", message: error.message, details: {} }
    if (error.code === "storage/not-found") return { code: "identity/not-found", message: error.message, details: {} }
    if (error.code === "storage/invalid-request") {
      return { code: "identity/invalid-request", message: error.message, details: {} }
    }
    return { code: "gateway/bad-request", message: error.message, details: {} }
  }
  return undefined
}
