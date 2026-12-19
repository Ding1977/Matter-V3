/**
 * `@matter/tool-issue` — shared `matter_issue` tool contract, local-first
 * operations, and the DSH native host adapter.
 *
 * MCP (in `@matter/mcp`) and DSH native tools both consume the contract and
 * operations exported here so action, parameter, and permission definitions
 * stay single-sourced.
 *
 * @module @matter/tool-issue
 */

export {
  ISSUE_TOOL_ACTIONS,
  ISSUE_TOOL_DESCRIPTION,
  ISSUE_TOOL_PARAMETERS,
  ISSUE_TOOL_PERMISSIONS,
  issueToolDshParameters,
  issueToolMcpSchema,
  issueToolPermissionOf,
  type IssueToolAction,
  type IssueToolParameterSpec,
  type IssueToolParameterType,
} from "./contract.ts"

export {
  runIssueAction,
  summaryOf,
  type IssueOperationContext,
  type IssueToolArgs,
  type IssueToolSummary,
} from "./operations.ts"

export {
  TOOL_ISSUE_ERROR_CODES,
  ToolIssueAbortError,
  ToolIssueError,
  type ToolIssueErrorCode,
} from "./errors.ts"

export {
  createMatterIssueTool,
  type MatterIssueToolOptions,
} from "./host.ts"
