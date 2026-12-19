/**
 * Structured failures for the `matter_issue` tool surface. Tool results keep
 * `name` and `code` for routing; models read the actionable `message`.
 *
 * @module @matter/tool-issue/errors
 */

import { HarnessError } from "@deepseek-ai/dsh-error"
import { TOOL_ABORTED } from "@deepseek-ai/dsh-tools"

/** Every failure {@link ToolIssueError} reports. */
export const TOOL_ISSUE_ERROR_CODES = [
  /** The requested action is not in the shared action matrix; pick a declared action. */
  "TOOL_ISSUE_UNKNOWN_ACTION",
  /** The caller's role is denied by the authorization matrix; report it and do not retry unchanged. */
  "TOOL_ISSUE_PERMISSION_DENIED",
] as const

/** One stable failure code from {@link TOOL_ISSUE_ERROR_CODES}. */
export type ToolIssueErrorCode = (typeof TOOL_ISSUE_ERROR_CODES)[number]

/** Expected `matter_issue` failure carrying a stable, machine-routable code. */
export class ToolIssueError extends HarnessError {
  override readonly code: ToolIssueErrorCode

  /**
   * @param code - stable failure code.
   * @param message - actionable detail; never parsed for routing.
   * @param options - standard error options, typically `{ cause }`.
   */
  constructor(code: ToolIssueErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = "ToolIssueError"
    this.code = code
  }
}

/** Cancellation carrying DSH's canonical `AbortError` identity and `ABORTED` code. */
export class ToolIssueAbortError extends HarnessError {
  override readonly code: typeof TOOL_ABORTED

  /**
   * @param message - actionable cancellation detail; never parsed for routing.
   * @param options - standard error options, typically `{ cause }`.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, TOOL_ABORTED, options)
    this.name = "AbortError"
    this.code = TOOL_ABORTED
  }
}

/**
 * Domain failure re-raised with this package's HarnessError identity. `name`
 * and `code` mirror the original failure so tool-result routing keeps the
 * domain classification, and `cause` is the original error.
 */
export class ToolIssueNormalizedError extends HarnessError {
  override readonly code: string

  /**
   * @param name - original domain error name.
   * @param code - original stable domain failure code.
   * @param message - original actionable detail.
   * @param cause - original domain error.
   */
  constructor(name: string, code: string, message: string, cause: unknown) {
    super(message, code, { cause })
    this.name = name
    this.code = code
  }
}

/**
 * Keep a domain failure's `name`/`code` routable across HarnessError package
 * instances. Errors that already extend this package's base or lack a string
 * `name`/`code` pass through unchanged.
 * @param error - failure caught at the tool boundary.
 * @returns the original error or a HarnessError wrapper preserving its identity and cause.
 */
export function normalizeToolIssueFailure(error: unknown): unknown {
  if (error instanceof HarnessError) return error
  if (typeof error !== "object" || error === null) return error
  const candidate = error as { readonly name?: unknown; readonly code?: unknown; readonly message?: unknown }
  if (typeof candidate.name !== "string" || candidate.name.length === 0
    || typeof candidate.code !== "string" || candidate.code.length === 0
    || typeof candidate.message !== "string") return error
  return new ToolIssueNormalizedError(candidate.name, candidate.code, candidate.message, error)
}
