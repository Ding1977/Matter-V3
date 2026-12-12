import { afterEach, describe, expect, it, vi } from "vitest"
import {
  COMMANDCODE_API,
  COMMANDCODE_BASE_URL,
  COMMANDCODE_PROVIDER,
  createCommandCodeSource,
  parseCommandCodeModels,
} from "../src/commandcode.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("Command Code catalog source", () => {
  it("keeps only models the chat-completions route can serve", () => {
    const models = parseCommandCodeModels({
      data: [
        {
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek V4.1 Flash",
          context_length: 1_000_000,
          supported_endpoints: ["/chat/completions", "/responses", "/messages"],
        },
        {
          id: "claude-sonnet-5",
          name: "Claude Sonnet 5",
          context_length: 1_000_000,
          supported_endpoints: ["/messages"],
        },
        { id: "no-endpoints", name: "No Endpoints" },
        { name: "No id", supported_endpoints: ["/chat/completions"] },
        null,
      ],
    })
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({
      provider: COMMANDCODE_PROVIDER,
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      displayName: "DeepSeek V4.1 Flash",
      type: "chat",
      api: COMMANDCODE_API,
      baseUrl: COMMANDCODE_BASE_URL,
      contextWindow: 1_000_000,
      source: "live",
    })
    expect(models[0]?.factsHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("merges the client listing into reasoning, modalities, caps, and prices", () => {
    const models = parseCommandCodeModels({
      data: [{
        id: "deepseek/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        context_length: 1_000_000,
        supported_endpoints: ["/chat/completions"],
      }],
    }, {
      catalogVersion: "client-v1",
      data: [{
        id: "deepseek/deepseek-v4.1-flash",
        aliases: ["deepseek-v4.1-flash-alias"],
        inputModalities: ["text", "image"],
        maxOutputTokens: 8192,
        reasoningEfforts: ["off", "low", "high", "max"],
        pricing: { inputCost: 0.15, outputCost: 0.6, cacheReadCost: 0.003 },
        display: { description: "V4.1 hybrid-attention reasoning with vision", badge: "free" },
      }],
    })
    expect(models[0]).toMatchObject({
      inputModalities: ["text", "image"],
      maxTokens: 8192,
      description: "V4.1 hybrid-attention reasoning with vision",
      badge: { text: "free", tone: "success" },
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, currency: "USD" },
      reasoning: {
        supported: true,
        efforts: [
          { id: "off", name: "Off", wire: null },
          { id: "low", name: "Low", wire: "low" },
          { id: "high", name: "High", wire: "high" },
          { id: "max", name: "Max", wire: "max" },
        ],
      },
    })
  })

  it("rejects a listing without a data array", () => {
    expect(() => parseCommandCodeModels({})).toThrow(/no data array/)
  })

  it("lists models without an authorization header when no key is configured", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      data: [
        {
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek V4.1 Flash",
          context_length: 1_000_000,
          supported_endpoints: ["/chat/completions"],
        },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const result = await createCommandCodeSource(async () => undefined).snapshot(COMMANDCODE_PROVIDER)
    expect(result.ok).toBe(true)
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(init?.headers).toBeUndefined()
  })

  it("fails rather than downgrading when the authenticated client listing fails", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("view=client")) return new Response("no", { status: 500 })
      return new Response(JSON.stringify({
        data: [{
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek V4.1 Flash",
          context_length: 1_000_000,
          supported_endpoints: ["/chat/completions"],
        }],
      }), { status: 200, headers: { "content-type": "application/json" } })
    })
    vi.stubGlobal("fetch", fetchMock)
    const result = await createCommandCodeSource(async () => "cmd-key").snapshot(COMMANDCODE_PROVIDER)
    expect(result).toMatchObject({ ok: false, applicable: true })
  })

  it("builds a live snapshot from the authenticated listing", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      data: [
        {
          id: "moonshotai/Kimi-K2.7-Code",
          name: "Kimi K2.7 Code",
          context_length: 256_000,
          supported_endpoints: ["/chat/completions"],
        },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const source = createCommandCodeSource(async () => "cmd-key")
    expect(source.supports(COMMANDCODE_PROVIDER)).toBe(true)
    expect(source.supports("opencode-go")).toBe(false)
    expect(source.listProviders?.()).toEqual([{
      provider: COMMANDCODE_PROVIDER,
      displayName: "Command Code",
      baseUrl: COMMANDCODE_BASE_URL,
      authEnv: ["COMMAND_CODE_API_KEY", "COMMANDCODE_API_KEY"],
      doc: "https://commandcode.ai/docs/provider",
    }])

    const result = await source.snapshot(COMMANDCODE_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.provider).toBe(COMMANDCODE_PROVIDER)
    expect(result.snapshot.source).toBe("live")
    expect(result.snapshot.models).toHaveLength(1)
    expect(result.snapshot.version).toMatch(/^[0-9a-f]{64}$/)
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe("https://api.commandcode.ai/provider/v1/models")
    expect(init?.headers).toEqual({ authorization: "Bearer cmd-key" })
  })
})
