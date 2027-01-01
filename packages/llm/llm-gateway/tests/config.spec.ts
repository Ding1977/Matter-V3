import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ensurePrivateDir } from "../src/atomic.ts"
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  GATEWAY_PROVIDER_IDS,
  GatewayConfigError,
  assertLoopbackHost,
  defaultConfig,
  defaultDataDir,
  exampleConfigJson,
  loadGatewayConfig,
  parseGatewayConfig,
  providerKind,
} from "../src/config.ts"

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "llm-gateway-config-"))
}

describe("gateway config", () => {
  it("builds a valid default config with loopback host and no secrets", () => {
    const config = defaultConfig()
    expect(config.host).toBe(DEFAULT_HOST)
    expect(config.port).toBe(DEFAULT_PORT)
    expect(config.auth).toBe("required")
    expect(Object.keys(config.providers).sort()).toEqual([...GATEWAY_PROVIDER_IDS].sort())
    expect(providerKind("minimax")).toBe("anthropic")
    expect(providerKind("qoder-agent")).toBe("agent")
    expect(providerKind("deepseek")).toBe("openai")
    const roundTrip = parseGatewayConfig(JSON.parse(JSON.stringify(config)) as unknown)
    expect(roundTrip).toEqual(config)
    const example = exampleConfigJson()
    expect(example).not.toMatch(/"(apiKey|secret|token)"\s*:/i)
  })

  it("keeps twelve providers with openrouter replacing volcengine", () => {
    expect(GATEWAY_PROVIDER_IDS).toHaveLength(12)
    expect(GATEWAY_PROVIDER_IDS).not.toContain("volcengine")
    expect(GATEWAY_PROVIDER_IDS).toContain("openrouter")
    expect(GATEWAY_PROVIDER_IDS).toContain("vercel")
    expect(GATEWAY_PROVIDER_IDS).toContain("amr")
    expect(GATEWAY_PROVIDER_IDS).toContain("gemini")
  })

  it("rejects wildcard and non-loopback hosts", () => {
    expect(assertLoopbackHost("127.0.0.1")).toBe("127.0.0.1")
    expect(assertLoopbackHost("::1")).toBe("::1")
    expect(assertLoopbackHost("localhost")).toBe("localhost")
    for (const host of ["0.0.0.0", "::", "*", "192.168.1.10", "", "example.com"]) {
      expect(() => assertLoopbackHost(host)).toThrow(GatewayConfigError)
    }
    expect(() => parseGatewayConfig({ ...defaultConfig(), host: "0.0.0.0" })).toThrow(/wildcard/)
    expect(() => parseGatewayConfig({ ...defaultConfig(), host: "10.0.0.2" })).toThrow(/not loopback/)
  })

  it("rejects invalid top-level fields", () => {
    const base = defaultConfig()
    expect(() => parseGatewayConfig(null)).toThrow(GatewayConfigError)
    expect(() => parseGatewayConfig([])).toThrow(GatewayConfigError)
    expect(() => parseGatewayConfig({ ...base, version: 2 })).toThrow(/version/)
    expect(() => parseGatewayConfig({ ...base, extra: true })).toThrow(/unknown field/)
    expect(() => parseGatewayConfig({ ...base, port: -1 })).toThrow(/port/)
    expect(() => parseGatewayConfig({ ...base, port: 65536 })).toThrow(/port/)
    expect(() => parseGatewayConfig({ ...base, port: 1.5 })).toThrow(/port/)
    expect(() => parseGatewayConfig({ ...base, auth: "open" })).toThrow(/auth/)
    expect(() => parseGatewayConfig({ ...base, catalogRefreshIntervalMs: -1 })).toThrow(/catalogRefreshIntervalMs/)
    expect(() => parseGatewayConfig({ ...base, upstreamTimeoutMs: 0 })).toThrow(/upstreamTimeoutMs/)
    expect(() => parseGatewayConfig({ ...base, adminKeyEnv: "" })).toThrow(/adminKeyEnv/)
    expect(() => parseGatewayConfig({ ...base, adminKey: 123 })).toThrow(/adminKey/)
  })

  it("rejects unknown providers, unknown fields, and plaintext keys", () => {
    const base = defaultConfig()
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, nope: {} } })).toThrow(/unknown provider/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { what: 1 } } })).toThrow(/unknown field/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { apiKey: "sk-leak" } } })).toThrow(/must not contain a plaintext apiKey/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { apiKeyEnv: [] } } })).toThrow(/apiKeyEnv/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { apiKeyEnv: [""] } } })).toThrow(/apiKeyEnv/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { baseURL: "ftp://x" } } })).toThrow(/http or https/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { baseURL: "not a url" } } })).toThrow(/valid URL/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { headers: { a: 1 } } } })).toThrow(/headers/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, "qoder-agent": { region: "eu" } } })).toThrow(/region/)
  })

  it("validates manual model overrides", () => {
    const base = defaultConfig()
    const ok = parseGatewayConfig({
      ...base,
      providers: {
        ...base.providers,
        zai: {
          models: [
            { id: "glm-x", name: "GLM X", contextWindow: 128000, maxTokens: 8192, input: ["text", "image"], reasoningEfforts: { low: "low", high: null }, cost: { input: 1, output: 2, currency: "USD" } },
            { id: "glm-y", reasoningEfforts: ["low", "high"] },
          ],
        },
      },
    })
    expect(ok.providers.zai.models?.map((model) => model.id)).toEqual(["glm-x", "glm-y"])
    const bad = (model: unknown) => () => parseGatewayConfig({ ...base, providers: { ...base.providers, zai: { models: [model] } } })
    expect(bad({ id: "a b" })).toThrow(/id/)
    expect(bad({ id: "a", contextWindow: 0 })).toThrow(/contextWindow/)
    expect(bad({ id: "a", input: ["smell"] })).toThrow(/modalities/)
    expect(bad({ id: "a", reasoningEfforts: "high" })).toThrow(/reasoningEfforts/)
    expect(bad({ id: "a", cost: { input: 1, output: 2 } })).toThrow(/currency/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, zai: { models: [{ id: "a" }, { id: "a" }] } } })).toThrow(/duplicate id/)
  })

  it("loads missing default config by creating a 0600 file and fails on bad files", () => {
    const dir = tempDir()
    try {
      const loaded = loadGatewayConfig({ dataDir: dir })
      expect(loaded.created).toBe(true)
      expect(loaded.config.version).toBe(1)
      const path = join(dir, "gateway.json")
      expect(existsSync(path)).toBe(true)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
      expect(parsed.version).toBe(1)
      expect(JSON.stringify(parsed)).not.toMatch(/"apiKey"\s*:|"apiKey"\s*:|sk-/)
      expect(() => loadGatewayConfig({ configPath: join(dir, "missing.json"), dataDir: dir })).toThrow(/not found/)
      const again = loadGatewayConfig({ dataDir: dir })
      expect(again.created).toBe(false)
      const bad = join(dir, "bad.json")
      chmodSync(path, 0o600)
      writeFileSync(bad, "{not json")
      expect(() => loadGatewayConfig({ configPath: bad, dataDir: dir })).toThrow(/not valid JSON/)
      writeFileSync(bad, JSON.stringify({ ...defaultConfig(), host: "0.0.0.0" }))
      expect(() => loadGatewayConfig({ configPath: bad, dataDir: dir })).toThrow(/wildcard/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("defaults the data directory and enforces 0700", () => {
    expect(defaultDataDir({}, "/home/u")).toBe("/home/u/.matter-llm-gateway")
    expect(defaultDataDir({ MATTER_GATEWAY_HOME: "/custom/gw" }, "/home/u")).toBe("/custom/gw")
    const dir = tempDir()
    try {
      const nested = join(dir, "private")
      ensurePrivateDir(nested)
      expect(statSync(nested).mode & 0o777).toBe(0o700)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
