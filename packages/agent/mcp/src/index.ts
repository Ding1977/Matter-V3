/**
 * `@matter/mcp` — the Matter MCP server's protocol layer.
 *
 * Two exports: the tool catalogue ({@link tools}) and a JSON-RPC handler
 * ({@link createMcpHandler}) that serves `initialize`, `tools/list`,
 * `tools/call`, `resources/list` and `resources/read`. A stdio transport is a
 * thin loop over the handler; keeping it out means the protocol is tested as
 * plain objects.
 *
 * Authorization is per request through a personal access token: a revoked token
 * stops working on the next call, and no token means no call.
 *
 * @module @matter/mcp
 */

export {
  createMcpHandler,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpHandler,
  type McpHandlerOptions,
} from "./handler.ts"

export {
  permissionOf,
  toolOf,
  tools,
  type ToolAction,
  type ToolDefinition,
} from "./tools.ts"

export { serveStdio, type StdioLike } from "./serve.ts"

export {
  runIssueAction,
  summaryOf,
  type IssueOperationContext,
  type IssueToolArgs,
  type IssueToolSummary,
} from "./issue-operations.ts"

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
} from "./issue-tool-contract.ts"
