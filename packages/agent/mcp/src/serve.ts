/**
 * Newline-delimited JSON transport over stdin/stdout.
 *
 * The MCP stdio transport is one JSON-RPC message per line; this loop is the
 * whole of it. Parsing lives in the handler, so a malformed line is answered with
 * a JSON-RPC parse error instead of killing the server — an agent client sends
 * several requests before reading any reply.
 *
 * @module @matter/mcp/serve
 */

import { createMcpHandler, type JsonRpcRequest, type McpHandlerOptions } from "./handler.ts"

/** Minimal readable/writable pair the loop needs, so tests can drive it. */
export interface StdioLike {
  readonly input: NodeJS.ReadableStream
  readonly output: NodeJS.WritableStream
}

/**
 * Serve JSON-RPC messages over a pair of streams.
 * @param options - handler options (database, workspace, token source).
 * @param streams - streams to read from and write to; defaults to process stdin/stdout.
 */
export function serveStdio(options: McpHandlerOptions, streams: StdioLike = {
  input: process.stdin,
  output: process.stdout,
}): void {
  const handler = createMcpHandler(options)
  let buffer = ""

  streams.input.setEncoding("utf8")
  streams.input.on("data", (chunk: string) => {
    buffer += chunk
    for (;;) {
      const newline = buffer.indexOf("\n")
      if (newline < 0) break
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line === "") continue
      try {
        const request = JSON.parse(line) as JsonRpcRequest
        streams.output.write(`${JSON.stringify(handler(request))}\n`)
      } catch {
        streams.output.write(`${JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "parse error" },
        })}\n`)
      }
    }
  })
}
