import { afterEach, describe, expect, it, vi } from "vitest"
import type { PriceBook } from "@matter/llm-pricing"
import { OPENCODE_DESCRIPTOR, createOpenCodeSource } from "../src/opencode.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("OpenCode provider", () => {
  it("declares the official route and account posture", () => {
    expect(OPENCODE_DESCRIPTOR.provider).toBe("opencode-go")
    expect(OPENCODE_DESCRIPTOR.route).toEqual({
      api: "openai-completions",
      baseURL: "https://opencode.ai/inference/go/openai/v1",
    })
    expect(OPENCODE_DESCRIPTOR.account.unit).toBe("percent")
  })

  it("builds catalog facts and reference books from the live listing", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      data: [{
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        type: "chat",
        context_window: 1_000_000,
        max_output_tokens: 128_000,
        input: ["text", "image"],
        cost: {
          text: {
            input: { price: 0.15, cache: { read: 0.02 } },
            output: { price: 0.6 },
          },
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const books = new Map<string, PriceBook>()
    const source = createOpenCodeSource(async () => "key", books)
    const result = await source.snapshot("opencode-go")
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models[0]).toMatchObject({
      id: "deepseek-v4.1-flash",
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      inputModalities: ["text", "image"],
    })
    expect(books.get("deepseek-v4.1-flash")?.base).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.02 })
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(init?.headers).toEqual({ authorization: "Bearer key" })
  })

  it("reports a missing key before calling upstream", async () => {
    const source = createOpenCodeSource(async () => undefined, new Map())
    await expect(source.snapshot("opencode-go")).resolves.toEqual({
      ok: false,
      applicable: true,
      error: "OpenCode Go credential is missing",
    })
  })
})
