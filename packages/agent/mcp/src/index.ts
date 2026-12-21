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
  createMatterHttpHandler,
  createMatterHttpServer,
  createMatterHttpsServer,
  type HttpHandler,
  type MatterHttpOptions,
  type MatterHttpsOptions,
} from "./http.ts"

export {
  createMcpHttpHandler,
  type McpHttpHandler,
  type McpHttpOptions,
} from "./mcp-http.ts"

export { CHANNEL_PANEL_HTML } from "./channel-panel.ts"
