import { describe, expect, it } from "vitest"
import { entriesOf, fetchQoderCatalog, modelsOf } from "../src/catalog.ts"
import type { QoderCredential } from "../src/credential.ts"

const CREDENTIAL: QoderCredential = {
  userID: "u-1",
  token: "dt-test-token",
  name: "Qoder User",
  email: "q@example.test",
  machineID: "0123456789abcdef-machine",
}

const ENTRY = {
  key: "qmodel_38max",
  display_name: "Ultimate",
  is_vl: true,
  context_config: { small: { token_count: 32_000 }, large: { token_count: 200_000 } },
  max_output_tokens: 8_192,
  thinking_config: { enabled: { efforts: { high: { is_default: false }, low: { is_default: true }, max: {} } } },
}

describe("Qoder catalog", () => {
  it("flattens grouped entries and deduplicates by key", () => {
    const entries = entriesOf({
      chat: [ENTRY, { ...ENTRY, display_name: "Duplicate group" }],
      assistant: [{ ...ENTRY, display_name: "Another group" }, { key: "other", display_name: "Other" }],
    })
    const models = modelsOf(entries)

    expect(entries).toHaveLength(4)
    expect(models).toHaveLength(2)
    expect(models[0]).toMatchObject({
      id: "qmodel_38max",
      name: "Ultimate",
      contextWindow: 200_000,
      maxTokens: 8_192,
      inputModalities: ["text", "image"],
      toolCall: true,
    })
    expect(models[0].reasoning?.efforts.map((effort) => effort.id)).toEqual(["low", "high", "max"])
    expect(models[0].reasoning?.defaultEffort).toBe("low")
  })

  it("uses the model id when two different models share a series label", () => {
    const models = modelsOf([
      { key: "qmodel-a", display_name: "Auto" },
      { key: "qmodel-b", display_name: "Auto" },
    ])

    expect(models.map((model) => model.name)).toEqual(["qmodel-a", "qmodel-b"])
  })

  it("advertises image input only for models the gateway marks visual", () => {
    const models = modelsOf([
      { key: "visual", display_name: "Visual", is_vl: true },
      { key: "plain", display_name: "Plain", is_vl: false },
      { key: "unmarked", display_name: "Unmarked" },
    ])

    expect(models.map((model) => model.inputModalities)).toEqual([
      ["text", "image"],
      ["text"],
      ["text"],
    ])
  })

  it("keeps the upstream credit multiplier per model", () => {
    const models = modelsOf([
      { key: "kmodel_latest", display_name: "Kimi K3.1 Pro", price_factor: 1 },
      { key: "xmodel", display_name: "MiMo V2.6 Pro", price_factor: "0.1" },
      { key: "plain", display_name: "Plain" },
    ])
    expect(models.map((model) => model.creditMultiplier)).toEqual([1, 0.1, undefined])
  })

  it("signs the catalog request and returns models", async () => {
    let seen: { url: string; headers: Headers; method?: string } | undefined
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(input), headers: new Headers(init?.headers), method: init?.method }
      return new Response(JSON.stringify({ chat: [ENTRY] }), { status: 200 })
    }) as typeof fetch

    const models = await fetchQoderCatalog(CREDENTIAL, {
      baseUrl: "https://gateway.qoder.com.cn",
      fetch: fetchImpl,
      timeoutMs: 1_000,
      now: () => 1_700_000_000_000,
    })

    expect(models).toHaveLength(1)
    expect(seen?.url).toBe("https://gateway.qoder.com.cn/algo/api/v2/model/list?Encode=1")
    expect(seen?.method).toBe("GET")
    expect(seen?.headers.get("Authorization")).toMatch(/^Bearer COSY\./)
  })

  it("reports an authentication failure with its status", async () => {
    const fetchImpl = (async () => new Response("expired", { status: 401 })) as typeof fetch

    await expect(fetchQoderCatalog(CREDENTIAL, {
      baseUrl: "https://gateway.qoder.com.cn",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).rejects.toMatchObject({
      name: "AgentFailureError",
      failure: { code: "AUTH", status: 401 },
    })
  })
})
