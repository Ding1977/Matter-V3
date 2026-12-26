import { describe, expect, it } from "vitest"
import type { DshModelFacts, DshModelSet } from "./llm-gateway-dsh-shadow.ts"
import {
  compareModelFacts,
  computeShadowReport,
  extractDshProvidersFromPatch,
  extractGatewayKey,
  fetchGatewayModels,
  formatSummary,
  normalizeAggregateProviders,
  parseGatewayModelsPayload,
  redactSecrets,
  resolveGatewayKey,
} from "./llm-gateway-dsh-shadow.ts"

describe("llm-gateway-dsh-shadow: patch and gateway parsing", () => {
  it("extracts llm-pi-ai.providers models from a top-level patch row", () => {
    const parsed = extractDshProvidersFromPatch([
      { id: "other", config: { providers: { ignored: { models: [{ id: "x" }] } } } },
      {
        id: "llm-pi-ai",
        config: {
          providers: {
            "opencode-go": {
              models: [
                {
                  id: "deepseek-v4.1-flash",
                  name: "DeepSeek V4.1 Flash",
                  contextWindow: 1000000,
                  maxTokens: 131072,
                  input: ["text", "image"],
                  reasoningEfforts: { off: null, low: "low" },
                  compat: { ignored: true },
                },
              ],
            },
            zai: { models: [] },
          },
        },
      },
    ])
    expect(parsed.found).toBe(true)
    expect(parsed.disabled).toBe(false)
    expect(Object.keys(parsed.providers)).toEqual(["opencode-go", "zai"])
    expect(parsed.providers["opencode-go"]).toEqual([
      {
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        contextWindow: 1000000,
        maxTokens: 131072,
        input: ["text", "image"],
        reasoningEfforts: { off: null, low: "low" },
      },
    ])
    expect(parsed.providers.zai).toEqual([])
  })

  it("finds llm-pi-ai inside insert rows and respects disabled", () => {
    const parsed = extractDshProvidersFromPatch([
      {
        insert: [
          { id: "llm-pi-ai", disabled: true, config: { providers: { minimax: { models: [{ id: "DeepSeek-Flash" }] } } } },
        ],
      },
    ])
    expect(parsed.found).toBe(true)
    expect(parsed.disabled).toBe(true)
    expect(parsed.providers.minimax?.map((model) => model.id)).toEqual(["DeepSeek-Flash"])
  })

  it("reports a missing llm-pi-ai row and rejects malformed patches", () => {
    expect(extractDshProvidersFromPatch([])).toEqual({ found: false, disabled: false, providers: {} })
    expect(() => extractDshProvidersFromPatch({})).toThrow("顶层必须是数组")
    expect(() => extractDshProvidersFromPatch([{ id: "llm-pi-ai", config: {} }])).toThrow("config.providers")
    expect(() => extractDshProvidersFromPatch([
      { id: "llm-pi-ai", config: { providers: { zai: { models: [{ name: "no-id" }] } } } },
    ])).toThrow("缺少 id")
  })

  it("parses gateway /v1/models with nested model ids and snake/camel fields", () => {
    const parsed = parseGatewayModelsPayload({
      object: "list",
      data: [
        {
          id: "commandcode/deepseek/deepseek-v4.1-flash",
          context_window: 1000000,
          max_tokens: 65536,
          input: ["text", "image"],
          reasoning_efforts: { low: "low", off: null },
        },
        {
          id: "opencode-go/glm-5.4",
          provider: "opencode-go",
          model: "glm-5.4",
          name: "OpenCode Go/GLM 5.4",
          contextWindow: 200000,
          maxTokens: 8192,
        },
      ],
    })
    expect(Object.keys(parsed.providers)).toEqual(["commandcode", "opencode-go"])
    expect(parsed.providers.commandcode?.[0]).toMatchObject({
      id: "commandcode/deepseek/deepseek-v4.1-flash",
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      contextWindow: 1000000,
      maxTokens: 65536,
      input: ["text", "image"],
      reasoningEfforts: { low: "low", off: null },
    })
    expect(parsed.providers["opencode-go"]?.[0]).toMatchObject({
      id: "opencode-go/glm-5.4",
      provider: "opencode-go",
      model: "glm-5.4",
      contextWindow: 200000,
      maxTokens: 8192,
    })
  })

  it("rejects malformed or duplicate gateway responses", () => {
    expect(() => parseGatewayModelsPayload({})).toThrow("data 数组")
    expect(() => parseGatewayModelsPayload({ data: [{ id: "/broken" }] })).toThrow("缺少 provider")
    expect(() => parseGatewayModelsPayload({
      data: [
        { id: "zai/glm-5.4", provider: "zai", model: "glm-5.4" },
        { id: "zai/glm-5.4", provider: "zai", model: "glm-5.4" },
      ],
    })).toThrow("重复模型 id")
  })
})

describe("llm-gateway-dsh-shadow: fact comparison and diff report", () => {
  const dshProvider = (models: DshModelFacts[]) => models

  it("compares facts order-insensitively and ignores absent or empty declarations", () => {
    expect(compareModelFacts(
      {
        id: "shared",
        contextWindow: 1000,
        maxTokens: 100,
        input: ["image", "text"],
        reasoningEfforts: { high: "high", low: "low" },
      },
      {
        id: "opencode-go/shared",
        provider: "opencode-go",
        model: "shared",
        contextWindow: 1000,
        maxTokens: 100,
        input: ["text", "image"],
        reasoningEfforts: { low: "low", high: "high" },
      },
    )).toEqual([])

    expect(compareModelFacts(
      { id: "shared", input: [], reasoningEfforts: false },
      { id: "opencode-go/shared", provider: "opencode-go", model: "shared" },
    )).toEqual([])

    expect(compareModelFacts(
      { id: "shared" },
      { id: "opencode-go/shared", provider: "opencode-go", model: "shared", contextWindow: 128000, input: ["text"] },
    )).toEqual([
      { field: "contextWindow", dsh: null, gateway: 128000 },
      { field: "input", dsh: null, gateway: ["text"] },
    ])
  })

  it("reports changed wire values and missing fields", () => {
    expect(compareModelFacts(
      { id: "x", contextWindow: 1000, maxTokens: 100, reasoningEfforts: { high: "high" } },
      { id: "zai/x", provider: "zai", model: "x", contextWindow: 2000, reasoningEfforts: { high: "max" } },
    )).toEqual([
      { field: "contextWindow", dsh: 1000, gateway: 2000 },
      { field: "maxTokens", dsh: 100, gateway: null },
      { field: "reasoningEfforts", dsh: { high: "high" }, gateway: { high: "max" } },
    ])
  })

  it("computes per-provider additions, losses, differences, mappings, and totals", () => {
    const dsh: DshModelSet = {
      providers: {
        "opencode-go": dshProvider([
          { id: "shared", contextWindow: 1000, maxTokens: 100, input: [] },
          { id: "dsh-only", contextWindow: 500 },
        ]),
        commandcode: dshProvider([
          { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek", input: ["text", "image"], reasoningEfforts: false },
        ]),
        zai: dshProvider([{ id: "glm-5.4", contextWindow: 1000000, maxTokens: 262144 }]),
        minimax: dshProvider([{ id: "DeepSeek-Flash" }]),
        legacy: dshProvider([{ id: "old-model" }]),
      },
    }
    const gateway = parseGatewayModelsPayload({
      data: [
        { id: "opencode-go/shared", provider: "opencode-go", model: "shared", contextWindow: 2000, maxTokens: 100 },
        { id: "opencode-go/new-model", provider: "opencode-go", model: "new-model" },
        { id: "minimax/DeepSeek-Flash", provider: "minimax", model: "DeepSeek-Flash" },
        {
          id: "commandcode/deepseek/deepseek-v4.1-flash",
          provider: "commandcode",
          model: "deepseek/deepseek-v4.1-flash",
          input: ["text", "image"],
          reasoningEfforts: { low: "low" },
        },
        { id: "zai/glm-5.4", provider: "zai", model: "glm-5.4", contextWindow: 1000000, maxTokens: 131072 },
        { id: "deepseek/deepseek-chat", provider: "deepseek", model: "deepseek-chat" },
        { id: "qoder-agent/dfmodel", model: "dfmodel", contextWindow: 1000000 },
      ],
    })
    const report = computeShadowReport(dsh, gateway)

    expect(report.mappings).toEqual([
      { dshProvider: "commandcode", gatewayProvider: "commandcode", via: "configured" },
      { dshProvider: "legacy", gatewayProvider: null, via: "none" },
      { dshProvider: "minimax", gatewayProvider: "minimax", via: "configured" },
      { dshProvider: "opencode-go", gatewayProvider: "opencode-go", via: "configured" },
      { dshProvider: "zai", gatewayProvider: "zai", via: "configured" },
    ])
    expect(report.gatewayOnlyProviders).toEqual(["deepseek", "qoder-agent"])
    expect(report.dshOnlyProviders).toEqual(["legacy"])

    const opencodeGo = report.providers.find((entry) => entry.provider === "opencode-go")
    expect(opencodeGo?.counts).toEqual({
      dsh: 2,
      gateway: 2,
      common: 1,
      gatewayOnly: 1,
      dshOnly: 1,
      different: 1,
    })
    expect(opencodeGo?.gatewayOnly).toEqual(["opencode-go/new-model"])
    expect(opencodeGo?.dshOnly).toEqual(["dsh-only"])
    expect(opencodeGo?.different).toEqual([
      { id: "opencode-go/shared", differences: [{ field: "contextWindow", dsh: 1000, gateway: 2000 }] },
    ])

    expect(report.providers.find((entry) => entry.provider === "commandcode")?.different).toEqual([
      {
        id: "commandcode/deepseek/deepseek-v4.1-flash",
        differences: [{ field: "reasoningEfforts", dsh: null, gateway: { low: "low" } }],
      },
    ])
    expect(report.providers.find((entry) => entry.provider === "zai")?.different).toEqual([
      { id: "zai/glm-5.4", differences: [{ field: "maxTokens", dsh: 262144, gateway: 131072 }] },
    ])
    expect(report.providers.find((entry) => entry.provider === "minimax")?.counts).toEqual({
      dsh: 1,
      gateway: 1,
      common: 1,
      gatewayOnly: 0,
      dshOnly: 0,
      different: 0,
    })
    expect(report.providers.find((entry) => entry.provider === "legacy")?.dshOnly).toEqual(["old-model"])
    expect(report.providers.find((entry) => entry.provider === "deepseek")).toMatchObject({
      dshProvider: null,
      gatewayProvider: "deepseek",
      counts: { dsh: 0, gateway: 1, common: 0, gatewayOnly: 1, dshOnly: 0, different: 0 },
      gatewayOnly: ["deepseek/deepseek-chat"],
    })
    expect(report.totals).toEqual({
      dshProviders: 5,
      gatewayProviders: 6,
      dshModels: 6,
      gatewayModels: 7,
      commonModels: 4,
      gatewayOnlyModels: 3,
      dshOnlyModels: 2,
      modelsWithDifferences: 3,
    })
  })

  it("falls back to same-name mapping for providers outside the explicit table", () => {
    const report = computeShadowReport(
      { providers: { "custom-gw": [{ id: "m1" }] } },
      parseGatewayModelsPayload({ data: [{ id: "custom-gw/m1", provider: "custom-gw", model: "m1" }] }),
    )
    expect(report.mappings).toEqual([{ dshProvider: "custom-gw", gatewayProvider: "custom-gw", via: "same-name" }])
    expect(report.totals.commonModels).toBe(1)
  })

  it("normalizes matter-gateway aggregate ids into gateway providers", () => {
    expect(normalizeAggregateProviders({
      providers: {
        "matter-gateway": [{ id: "trae-agent/deepseek-v4.1-flash-1214", name: "Trae" }],
      },
    })).toEqual({
      providers: {
        "trae-agent": [{ id: "deepseek-v4.1-flash-1214", name: "Trae" }],
      },
    })
    const report = computeShadowReport(
      {
        providers: {
          "matter-gateway": [
            { id: "zai/glm-5.3", name: "Zai/GLM 5.3", contextWindow: 1000 },
            { id: "commandcode/deepseek/deepseek-v4.1-flash", name: "Command Code/DeepSeek", contextWindow: 1000 },
          ],
          "trae-agent": [{ id: "deepseek-v4.1-flash-1214", name: "Trae" }],
        },
      },
      parseGatewayModelsPayload({
        data: [
          { id: "zai/glm-5.3", provider: "zai", model: "glm-5.3", name: "Zai/GLM 5.3", contextWindow: 1000 },
          {
            id: "commandcode/deepseek/deepseek-v4.1-flash",
            provider: "commandcode",
            model: "deepseek/deepseek-v4.1-flash",
            name: "Command Code/DeepSeek",
            contextWindow: 1000,
          },
          {
            id: "trae-agent/deepseek-v4.1-flash-1214",
            provider: "trae-agent",
            model: "deepseek-v4.1-flash-1214",
            name: "Trae",
          },
        ],
      }),
    )
    expect(report.mappings.map((mapping) => mapping.dshProvider)).toEqual(["commandcode", "trae-agent", "zai"])
    expect(report.totals).toMatchObject({
      dshProviders: 3,
      gatewayProviders: 3,
      dshModels: 3,
      gatewayModels: 3,
      commonModels: 3,
      gatewayOnlyModels: 0,
      dshOnlyModels: 0,
      modelsWithDifferences: 0,
    })
  })

  it("formats a concise summary with examples and truncation", () => {
    const report = computeShadowReport(
      { providers: { "opencode-go": dshProvider([{ id: "kept" }, { id: "gone" }]) } },
      parseGatewayModelsPayload({
        data: [
          { id: "opencode-go/kept", provider: "opencode-go", model: "kept", contextWindow: 2000 },
          { id: "opencode-go/new-1", provider: "opencode-go", model: "new-1" },
          { id: "opencode-go/new-2", provider: "opencode-go", model: "new-2" },
          { id: "opencode-go/new-3", provider: "opencode-go", model: "new-3" },
        ],
      }),
    )
    const summary = formatSummary(report, {
      profile: "desktop",
      patchPath: "/tmp/example/cordis.patch.yml",
      gatewayUrl: "http://127.0.0.1:4320/",
      sampleLimit: 1,
    })
    expect(summary).toContain("dry-run")
    expect(summary).toContain("opencode-go → opencode-go（显式映射）")
    expect(summary).toContain("网关有/DSH 无（切换后可新增）（3）: opencode-go/new-1 …（共 3 个，完整列表见 --json）")
    expect(summary).toContain("DSH 有/网关无（切换后会丢）（1）: gone")
    expect(summary).toContain("同名不同 limit/能力（1）")
    expect(summary).not.toContain("MATTER_GATEWAY_KEY=")
  })
})

describe("llm-gateway-dsh-shadow: key handling and gateway fetch", () => {
  it("reads plain keys, one-key JSON, and active keys from gateway-keys.json", () => {
    expect(extractGatewayKey("  vk-plain-value  \n", "test")).toBe("vk-plain-value")
    expect(extractGatewayKey('{"key":"vk-json-value"}', "test")).toBe("vk-json-value")
    expect(extractGatewayKey(JSON.stringify({
      version: 1,
      keys: [
        { id: "revoked", key: "vk-revoked-secret", revokedAt: "2026-01-01T00:00:00Z", allow: ["*"] },
        { id: "active", key: "vk-active-secret", allow: ["*"] },
      ],
    }), "test")).toBe("vk-active-secret")
  })

  it("never includes a key or file content in errors", () => {
    const secret = "vk-donotprintthissecret"
    for (const action of [
      () => extractGatewayKey("", "key 文件 /tmp/key"),
      () => extractGatewayKey(`{"keys":[{"key":"${secret}","revokedAt":"now"}]}`, "key 文件 /tmp/key"),
      () => extractGatewayKey(`{"other":"${secret}"}`, "key 文件 /tmp/key"),
      () => extractGatewayKey(`{bad ${secret}`, "key 文件 /tmp/key"),
      () => resolveGatewayKey({ env: {}, keyFrom: "/tmp/key", readFile: () => { throw new Error(secret) } }),
      () => resolveGatewayKey({ env: {} }),
    ]) {
      try {
        action()
        throw new Error("expected failure")
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        expect(message).not.toContain(secret)
      }
    }
  })

  it("resolves keyFrom before MATTER_GATEWAY_KEY", () => {
    expect(resolveGatewayKey({
      env: { MATTER_GATEWAY_KEY: "vk-env-value" },
      keyFrom: "/tmp/key",
      readFile: () => "vk-file-value\n",
    })).toBe("vk-file-value")
    expect(resolveGatewayKey({ env: { MATTER_GATEWAY_KEY: " vk-env-value " } })).toBe("vk-env-value")
  })

  it("redacts credential-shaped strings in diagnostics", () => {
    const output = redactSecrets("invalid vk-0123456789abcdef Bearer sk-secret-token")
    expect(output).not.toContain("vk-0123456789abcdef")
    expect(output).not.toContain("sk-secret-token")
  })

  it("fetches and normalizes /v1/models with a Bearer key", async () => {
    const key = "vk-test-should-not-leak"
    let seenUrl = ""
    let seenAuth = ""
    const models = await fetchGatewayModels({
      gatewayUrl: "http://127.0.0.1:4320/",
      key,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(input)
        const headers = new Headers(init?.headers)
        seenAuth = headers.get("authorization") ?? ""
        return new Response(JSON.stringify({
          object: "list",
          data: [{ id: "zai/glm-5.4", provider: "zai", model: "glm-5.4" }],
        }), { status: 200, headers: { "content-type": "application/json" } })
      }) as typeof fetch,
    })
    expect(seenUrl).toBe("http://127.0.0.1:4320/v1/models")
    expect(seenAuth).toBe(`Bearer ${key}`)
    expect(models.providers.zai?.[0]?.id).toBe("zai/glm-5.4")
  })

  it("redacts the key from non-2xx gateway errors", async () => {
    const key = "vk-test-should-not-leak"
    let message = ""
    try {
      await fetchGatewayModels({
        gatewayUrl: "http://127.0.0.1:4320",
        key,
        fetchImpl: (async () => new Response(`bad key ${key}`, { status: 401 })) as typeof fetch,
      })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain("HTTP 401")
    expect(message).not.toContain(key)
  })
})
