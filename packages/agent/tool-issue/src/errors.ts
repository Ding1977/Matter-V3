/**
 * Structured failures for the `matter_issue` tool surface. Tool results keep
 * `name` and `code` for routing; models read the actionable `message`.
 *
 * This module stays free of DSH imports so the standalone data service can
 * share the tool contract and operations without loading DSH packages.
 *
 * @module @matter/tool-issue/errors
 */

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
export class ToolIssueError extends Error {
  readonly code: ToolIssueErrorCode

  /**
   * @param code - stable failure code.
   * @param message - actionable detail; never parsed for routing.
   * @param options - standard error options, typically `{ cause }`.
   */
  constructor(code: ToolIssueErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ToolIssueError"
    this.code = code
  }
}

/** Manual argument validation failure compatible with the DSH INVALID_ARGS shape. */
export class ToolArgsError extends Error {
  readonly code = "INVALID_ARGS"

  /** @param messages - one or more validation messages. */
  constructor(messages: readonly string[]) {
    super(messages.join("; "))
    this.name = "ToolArgsError"
  }
}
