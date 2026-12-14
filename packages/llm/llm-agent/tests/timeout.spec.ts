import { describe, expect, it } from "vitest"
import { AgentFailureError } from "../src/failure.ts"
import { classifyAgentFailure, normalizeAgentFailure } from "../src/failure.ts"
import type { FailureTable } from "../src/contract.ts"
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  asStreamIdleFailure,
  connectGuard,
  idleGuardedBody,
  isTimeoutError,
  resolveAgentTimeouts,
} from "../src/timeout.ts"

const TABLE: FailureTable = {
  provider: "fake",
  rules: [{ providerCode: "timeout", code: "TIMEOUT", retryable: true }],
  fallbackCode: "UNKNOWN",
}

function bodyOf(chunks: readonly (string | number)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (typeof chunk === "number") {
          await new Promise((resolve) => setTimeout(resolve, chunk))
          continue
        }
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
}

async function drain(body: ReadableStream<Uint8Array>): Promise<string> {
  let text = ""
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    text += new TextDecoder().decode(chunk)
  }
  return text
}

describe("resolveAgentTimeouts", () => {
  it("applies the documented defaults", () => {
    expect(resolveAgentTimeouts()).toEqual({
      connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    })
  })

  it("keeps explicit overrides", () => {
    expect(resolveAgentTimeouts({ connectTimeoutMs: 1_000, streamIdleTimeoutMs: 2_000 })).toEqual({
      connectTimeoutMs: 1_000,
      streamIdleTimeoutMs: 2_000,
    })
  })

  it("rejects a bound that is not a positive integer", () => {
    expect(() => resolveAgentTimeouts({ connectTimeoutMs: 0 })).toThrow(RangeError)
    expect(() => resolveAgentTimeouts({ streamIdleTimeoutMs: 1.5 })).toThrow(RangeError)
    expect(() => resolveAgentTimeouts({ connectTimeoutMs: -1 })).toThrow(RangeError)
  })
})

describe("connectGuard", () => {
  it("aborts with a TimeoutError when the deadline expires", async () => {
    const guard = connectGuard(undefined, 10)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(guard.signal.aborted).toBe(true)
    expect(isTimeoutError(guard.signal.reason)).toBe(true)
    guard.release()
  })

  it("keeps the signal armed after release for a response that already arrived", async () => {
    const guard = connectGuard(undefined, 20)
    guard.release()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(guard.signal.aborted).toBe(false)
  })

  it("still honours caller cancellation after release", async () => {
    const caller = new AbortController()
    const guard = connectGuard(caller.signal, 5_000)
    guard.release()
    caller.abort()
    expect(guard.signal.aborted).toBe(true)
  })
})

describe("idleGuardedBody", () => {
  it("passes a stream through while it keeps producing", async () => {
    const guarded = idleGuardedBody(bodyOf(["a", 20, "b", 20, "c"]), 200)
    await expect(drain(guarded)).resolves.toBe("abc")
  })

  it("aborts a stream that goes silent past the idle bound", async () => {
    const guarded = idleGuardedBody(bodyOf(["first", 300, "late"]), 60)
    const started = Date.now()
    await expect(drain(guarded)).rejects.toSatisfy((error: unknown) => isTimeoutError(error))
    expect(Date.now() - started).toBeLessThan(300)
  })

  it("does not trip when the first chunk arrives inside the bound", async () => {
    const guarded = idleGuardedBody(bodyOf([30, "only"]), 200)
    await expect(drain(guarded)).resolves.toBe("only")
  })
})

describe("timeout classification", () => {
  it("maps a bare TimeoutError to TIMEOUT instead of UNKNOWN", () => {
    const timeout = new DOMException("no data", "TimeoutError")
    expect(normalizeAgentFailure(timeout)).toMatchObject({ code: "TIMEOUT", message: "no data" })
    expect(classifyAgentFailure(TABLE, timeout)).toMatchObject({
      failure: { code: "TIMEOUT" },
      disposition: "retry",
    })
  })

  it("maps a bare AbortError to ABORTED", () => {
    expect(normalizeAgentFailure(new DOMException("stopped", "AbortError"))).toMatchObject({ code: "ABORTED" })
  })

  it("keeps a vendor failure untouched", () => {
    const failure = new AgentFailureError({ code: "QUOTA", message: "out of credits" })
    expect(normalizeAgentFailure(failure)).toEqual({ code: "QUOTA", message: "out of credits" })
  })

  it("does not read a caller cancellation as a timeout", () => {
    const caller = new AbortController()
    caller.abort()
    expect(isTimeoutError(new DOMException("stopped", "TimeoutError"), caller.signal)).toBe(false)
  })

  it("converts an idle trip into a retryable vendor failure", () => {
    const converted = asStreamIdleFailure(new DOMException("silent", "TimeoutError"), "Trae", 300_000)
    expect(converted?.failure).toEqual({
      code: "TIMEOUT",
      message: "Trae stream produced no data for 300000ms",
      providerCode: "timeout",
    })
    expect(asStreamIdleFailure(new Error("other"), "Trae", 1)).toBeUndefined()
  })
})
