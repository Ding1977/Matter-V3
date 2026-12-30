import { describe, expect, it } from "vitest"
import { createMatterHttpClient } from "@matter/matter-http-client"
import type { EventFrameDto } from "../src/dto.ts"
import { RealtimeRemoteBackend } from "../src/remote-backend.ts"

const frame = (seq: number): EventFrameDto => ({
  seq,
  type: "issue/created",
  entityKind: "issue",
  entityId: `ISS-${String(seq)}`,
  at: 1_000,
})

/** One SSE frame block terminated with the given line ending. */
function blockFor(value: EventFrameDto, eol: string): string {
  return `id: ${String(value.seq)}${eol}event: ${value.type}${eol}data: ${JSON.stringify(value)}${eol}${eol}`
}

async function collect(blocks: readonly string[]): Promise<readonly EventFrameDto[]> {
  const client = createMatterHttpClient({
    baseUrl: "http://matter.test",
    token: "token",
    fetch: async () => new Response(blocks.join(""), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  })
  const backend = new RealtimeRemoteBackend(client)
  const frames: EventFrameDto[] = []
  for await (const value of backend.follow({ since: 0, signal: new AbortController().signal })) frames.push(value)
  return frames
}

describe("RealtimeRemoteBackend", () => {
  it("reads frames terminated with LF", async () => {
    expect(await collect([blockFor(frame(1), "\n"), blockFor(frame(2), "\n")])).toEqual([frame(1), frame(2)])
  })

  it("reads frames terminated with CRLF", async () => {
    expect(await collect([blockFor(frame(1), "\r\n"), blockFor(frame(2), "\r\n")])).toEqual([frame(1), frame(2)])
  })

  it("reads a stream that mixes line endings", async () => {
    expect(await collect([blockFor(frame(1), "\n"), blockFor(frame(2), "\r\n")])).toEqual([frame(1), frame(2)])
  })

  it("rejects a malformed frame", async () => {
    await expect(collect(["data: {not json\n\n"])).rejects.toMatchObject({ code: "http/invalid-response" })
  })
})
