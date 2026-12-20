/**
 * Transparent SSE proxy for the DSH host's `/api/v1/events` route in remote mode.
 *
 * The proxy forwards the caller's Authorization and Cookie headers to the
 * standalone Matter service; the upstream service remains the only authority
 * on token validity, role and frame visibility. No adapter token is injected,
 * so an anonymous caller still receives the upstream 401.
 *
 * @module @matter/realtime-controller/remote-sse-proxy
 */

import type { IncomingMessage, ServerResponse } from "node:http"
import { SSE_PATH } from "./sse.ts"

/** Header names forwarded verbatim to the upstream SSE endpoint. */
const FORWARDED_HEADERS = ["authorization", "cookie", "last-event-id"] as const

/**
 * Build the remote-mode SSE route handler.
 * @param baseUrl - normalized standalone service origin.
 * @param fetchImpl - fetch override, mainly for tests.
 * @returns handler answering one incoming request.
 */
export function createRemoteSseProxy(
  baseUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8" })
      res.end(JSON.stringify({ error: "method-not-allowed" }))
      return
    }
    const incoming = new URL(req.url ?? SSE_PATH, "http://matter.invalid")
    const query = incoming.search === "" ? "" : incoming.search
    const headers = new Headers({ accept: "text/event-stream" })
    for (const name of FORWARDED_HEADERS) {
      const value = req.headers[name]
      const first = typeof value === "string" ? value : value?.[0]
      if (first !== undefined) headers.set(name, first)
    }
    const abort = new AbortController()
    res.on("close", () => { abort.abort() })
    let upstream: Response
    try {
      upstream = await fetchImpl(`${baseUrl}${SSE_PATH}${query}`, {
        method: req.method,
        headers,
        signal: abort.signal,
      })
    } catch {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ error: "upstream-unavailable" }))
      }
      return
    }
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => "")
      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
        "cache-control": "no-store",
      })
      res.end(text)
      return
    }
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    })
    if (req.method === "HEAD" || upstream.body === null) {
      res.end()
      return
    }
    const reader = upstream.body.getReader()
    try {
      for (;;) {
        if (abort.signal.aborted) break
        const chunk = await reader.read()
        if (chunk.done) break
        if (!res.write(Buffer.from(chunk.value))) {
          await new Promise<void>((resolveDrain) => {
            const done = (): void => { res.off("drain", done); resolveDrain() }
            res.once("drain", done)
            abort.signal.addEventListener("abort", () => { res.off("drain", done); resolveDrain() }, { once: true })
          })
        }
      }
    } catch {
      // Client disconnect or upstream abort ends the stream.
    } finally {
      try { await reader.cancel() } catch { /* already closed */ }
      if (!res.writableEnded) res.end()
    }
  }
}
