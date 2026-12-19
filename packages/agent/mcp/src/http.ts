/**
 * MCP Streamable HTTP transport (JSON response path).
 *
 * One `POST /mcp` request carries one JSON-RPC 2.0 message and `Authorization:
 * Bearer <PAT>`. The token is verified before any JSON-RPC method runs, so a
 * missing or revoked token answers HTTP 401 instead of leaking tool metadata.
 * Batch requests and server-initiated streams are not served; notifications
 * answer HTTP 202 with no body. Each handled request builds a fresh tool handler
 * whose token resolver reads this request's token, so revocation applies on the
 * next call.
 *
 * @module @matter/mcp/http
 */

import type { IncomingMessage, ServerResponse } from "node:http"
import { createIdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { createMcpHandler, type JsonRpcRequest } from "./handler.ts"

/** Options for the HTTP MCP endpoint. */
export interface McpHttpOptions {
  /** Open Matter database. */
  readonly db: MatterDb
  /** Workspace every call acts in. */
  readonly workspaceId: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Maximum accepted request body in bytes; defaults to 1 MiB. */
  readonly maxBodyBytes?: number
}

/** Request handler answering HTTP requests. */
export type McpHttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

/** Write one JSON-RPC or error response. */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  })
  res.end(JSON.stringify(body))
}

/** Write one JSON-RPC error response. */
function sendRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  sendJson(res, status, { jsonrpc: "2.0", id: null, error: { code, message } })
}

/** Extract the bearer token from the request. */
function bearerOf(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  const value = typeof header === "string" ? header : header?.[0]
  if (value === undefined) return undefined
  const token = /^Bearer\s+(.+)$/i.exec(value.trim())?.[1]?.trim()
  return token === undefined || token === "" ? undefined : token
}

/** Read a bounded JSON body from the request. */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<{ readonly kind: "ok"; readonly text: string } | { readonly kind: "too-large" } | { readonly kind: "failed" }> {
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
      bytes += buffer.byteLength
      if (bytes > maxBytes) return { kind: "too-large" }
      chunks.push(buffer)
    }
  } catch {
    return { kind: "failed" }
  }
  return { kind: "ok", text: Buffer.concat(chunks).toString("utf8") }
}

/**
 * Build the HTTP MCP handler over one database.
 * @param options - database, workspace, clock and body limit.
 * @returns handler answering `POST /mcp` (other methods get 405).
 */
export function createMcpHttpHandler(options: McpHttpOptions): McpHttpHandler {
  const { db, workspaceId } = options
  const now = options.now ?? Date.now
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const identity = createIdentityService(db, { now })

  return async (req, res) => {
    if (req.method !== "POST") {
      sendRpcError(res, 405, -32600, "method not allowed: use POST /mcp")
      return
    }
    const token = bearerOf(req)
    if (token === undefined) {
      sendRpcError(res, 401, -32001, "unauthorized: a valid personal access token is required")
      return
    }
    const verified = identity.verifyPersonalToken({ token })
    if (verified === undefined || identity.resolvePrincipal({ workspaceId, userId: verified.userId }) === undefined) {
      sendRpcError(res, 401, -32001, "unauthorized: a valid personal access token is required")
      return
    }

    const body = await readBody(req, maxBodyBytes)
    if (body.kind === "too-large") {
      sendRpcError(res, 413, -32600, "request body too large")
      return
    }
    if (body.kind === "failed") {
      sendRpcError(res, 400, -32700, "parse error")
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body.text) as unknown
    } catch {
      sendRpcError(res, 400, -32700, "parse error")
      return
    }
    if (Array.isArray(parsed) || typeof parsed !== "object" || parsed === null || typeof (parsed as { method?: unknown }).method !== "string") {
      sendRpcError(res, 400, -32600, "invalid request")
      return
    }
    const request = parsed as JsonRpcRequest
    const handler = createMcpHandler({ db, workspaceId, now, resolveToken: () => token })
    if (!("id" in request) || request.id === undefined) {
      handler(request)
      res.writeHead(202, { "cache-control": "no-store", connection: "close" })
      res.end()
      return
    }
    sendJson(res, 200, handler(request))
  }
}
