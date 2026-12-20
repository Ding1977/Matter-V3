import { describe, expect, it } from "vitest"
import { parseChannelEventBlock, runChannelEventStream, type ChannelEventFrame, type ChannelStreamState } from "../src/client/channel-stream.ts"

const encoder = new TextEncoder()
const frame = (seq: number, type = "channel/message"): string => `id: ${String(seq)}\nevent: channel-event\ndata: ${JSON.stringify({ seq, type, channelId: "CHN-1", at: 1000 + seq, payload: { channelId: "CHN-1", messageId: `MSG-${String(seq)}`, seq } })}\n\n`

describe("native channel event stream client", () => {
  it("parses signed-ready-ready/keepalive blocks and validates channel-event envelopes", () => {
    expect(parseChannelEventBlock("retry: 1000\nevent: ready\ndata: {\"since\":0}")).toBeUndefined()
    expect(parseChannelEventBlock(": keepalive")).toBeUndefined()
    expect(parseChannelEventBlock(frame(7))).toMatchObject({ seq: 7, type: "channel/message", channelId: "CHN-1", at: 1007, payload: { messageId: "MSG-7" } })
    expect(() => parseChannelEventBlock('event: channel-event\ndata: {"seq":"bad"}')).toThrow(/malformed/)
  })

  it("reconnects from the last received seq with backoff and reports live state after the second stream opens", async () => {
    const urls: string[] = []; const events: ChannelEventFrame[] = []; const states: [ChannelStreamState, number][] = []
    const controller = new AbortController(); let calls = 0
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      urls.push(String(input)); calls += 1
      expect((init?.headers as Record<string, string>)["authorization"]).toBe("Bearer memory-only-pat")
      expect(init?.credentials).toBe("omit")
      if (calls === 1) {
        const stream = new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(encoder.encode("retry: 1000\nevent: ready\ndata: {\"since\":0}\n\n"))
          const first = frame(1); controller.enqueue(encoder.encode(first.slice(0, 30)))
          controller.enqueue(encoder.encode(first.slice(30) + frame(2)))
          controller.close()
        } })
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(encoder.encode(frame(3)))
        controller.close()
      } })
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }) as typeof fetch
    await runChannelEventStream({
      baseUrl: "http://matter.test/", auth: { kind: "pat", token: "memory-only-pat" }, signal: controller.signal, fetchImpl, retryBaseMs: 5, retryMaxMs: 20,
      onState: (state, failures) => states.push([state, failures]),
      onEvent: event => { events.push(event); if (event.seq === 3) controller.abort() },
    })
    expect(urls).toEqual(["http://matter.test/api/v1/agent-channels/events?since=0", "http://matter.test/api/v1/agent-channels/events?since=2"])
    expect(events.map(event => event.seq)).toEqual([1, 2, 3])
    expect(states).toEqual([["connecting", 0], ["live", 0], ["reconnecting", 1], ["connecting", 1], ["live", 0]])
  })

  it("uses the browser Matter session cookie with credentials instead of an Authorization header", async () => {
    const controller = new AbortController(); const seen: { headers: Record<string, string>; credentials?: RequestCredentials }[] = []
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push({ headers: init?.headers as Record<string, string>, ...(init?.credentials === undefined ? {} : { credentials: init.credentials }) })
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encoder.encode(frame(4))); controller.close() } })
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }) as typeof fetch
    await runChannelEventStream({
      baseUrl: "http://matter.test", auth: { kind: "session" }, signal: controller.signal, fetchImpl, retryBaseMs: 5, retryMaxMs: 20,
      onEvent: event => { if (event.seq === 4) controller.abort() },
    })
    expect(seen).toEqual([{ headers: { accept: "text/event-stream" }, credentials: "include" }])
  })

  it("does not reconnect on fatal 401 and stops cleanly on abort", async () => {
    const controller = new AbortController(); let calls = 0; const states: ChannelStreamState[] = []
    const fetchImpl = (async () => { calls += 1; return new Response("unauthorized", { status: 401 }) }) as typeof fetch
    await runChannelEventStream({ baseUrl: "http://matter.test", auth: { kind: "pat", token: "bad" }, signal: controller.signal, fetchImpl, retryBaseMs: 5, onState: state => states.push(state), onEvent: () => { throw new Error("must not emit") } })
    expect(calls).toBe(1)
    expect(states).toEqual(["connecting", "reconnecting"])
    const aborted = new AbortController(); aborted.abort(); let abortedCalls = 0
    await runChannelEventStream({ baseUrl: "http://matter.test", auth: { kind: "pat", token: "x" }, signal: aborted.signal, fetchImpl: (async () => { abortedCalls += 1; return new Response(null, { status: 500 }) }) as typeof fetch, onEvent: () => {} })
    expect(abortedCalls).toBe(0)
  })
})
