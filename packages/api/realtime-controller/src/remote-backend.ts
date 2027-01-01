/**
 * HTTP adapter for the realtime backend port.
 *
 * Reads the standalone service's SSE stream (`GET /api/v1/events?since=N`) and
 * yields the same wire frames the local outbox follower produces. The upstream
 * service enforces token role and validates the stream; cancellation closes the
 * upstream request.
 *
 * @module @matter/realtime-controller/remote-backend
 */

import { MatterRemoteError, type MatterHttpClient } from "@matter/matter-http-client"
import type { EventFrameDto } from "./dto.ts"
import { SSE_PATH } from "./sse.ts"
import type { FollowOptions, RealtimeBackend } from "./service.ts"

/** Remote implementation of {@link RealtimeBackend} over the service's SSE stream. */
export class RealtimeRemoteBackend implements RealtimeBackend {
  /**
   * @param client - Matter HTTP client bound to the standalone service.
   */
  constructor(private readonly client: MatterHttpClient) {}

  follow(options: FollowOptions): AsyncIterable<EventFrameDto> {
    return this.stream(options)
  }

  private async *stream(options: FollowOptions): AsyncIterable<EventFrameDto> {
    let response: Response
    try {
      response = await this.client.request(`${SSE_PATH}?since=${String(options.since)}`, {
        method: "GET",
        headers: { accept: "text/event-stream" },
        signal: options.signal,
      })
    } catch (error) {
      if (options.signal.aborted) return
      throw error
    }
    if (!response.ok || response.body === null) {
      const text = await response.text().catch(() => "")
      throw new MatterRemoteError(
        response.status === 401 ? "identity/unauthorized" : "http/transport-failed",
        `Matter event stream failed (HTTP ${String(response.status)})${text === "" ? "" : `: ${text.slice(0, 200)}`}`,
      )
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for (;;) {
        if (options.signal.aborted) break
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        for (;;) {
          // Frame boundaries survive a proxy that rewrites line endings, so both LF and CRLF split.
          const boundary = /\r?\n\r?\n/.exec(buffer)
          if (boundary === null) break
          const block = buffer.slice(0, boundary.index)
          buffer = buffer.slice(boundary.index + boundary[0].length)
          const dataLine = block.split(/\r?\n/).find(line => line.startsWith("data:"))
          if (dataLine === undefined) continue
          let frame: EventFrameDto
          try {
            frame = JSON.parse(dataLine.slice("data:".length).trim()) as EventFrameDto
          } catch {
            throw new MatterRemoteError("http/invalid-response", "Matter event stream sent a malformed frame")
          }
          yield frame
        }
      }
    } catch (error) {
      if (options.signal.aborted) return
      if (error instanceof MatterRemoteError) throw error
      if (error instanceof Error && error.name === "AbortError") return
      const message = error instanceof Error ? error.message : String(error)
      throw new MatterRemoteError("http/transport-failed", `Matter event stream failed: ${message}`)
    } finally {
      try { await reader.cancel() } catch { /* stream already closed */ }
    }
  }
}
