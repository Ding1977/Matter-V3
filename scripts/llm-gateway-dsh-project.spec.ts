import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { parse as parseYaml } from "yaml"
import { parseGatewayModelsPayload } from "./llm-gateway-dsh-shadow.ts"
import {
  extractKeyFromText,
  GATEWAY_MODELS_END,
  GATEWAY_MODELS_START,
  projectGatewayModels,
  projectPatchText,
  projectTraeDefaultModel,
  renderModelList,
  replaceGeneratedBlock,
  resolveProjectKey,
  runCli,
  TRAE_MODEL_END,
  TRAE_MODEL_START,
} from "./llm-gateway-dsh-project.ts"

const GATEWAY_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "trae-agent/deepseek-v4.1-flash-1214",
      provider: "trae-agent",
      model: "deepseek-v4.1-flash-1214",
      name: "Trae CN/DeepSeek-V4.1-Flash-1214",
      contextWindow: 1000000,
      maxTokens: 128000,
      input: ["text", "image"],
      reasoningEfforts: { low: "light", high: "high", max: "extra_high" },
    },
    {
      id: "zai/glm-5.3",
      provider: "zai",
      model: "glm-5.3",
      name: "Zai/GLM 5.3",
      contextWindow: 1000000,
      maxTokens: 131072,
      input: ["text", "image", "file"],
    },
    {
      id: "commandcode/deepseek/deepseek-v4.1-flash",
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      name: "Command Code/DeepSeek: \"4.1\"",
      contextWindow: 1000000,
      input: ["text", "image", "file"],
    },
  ],
}

function gatewaySet() {
  return parseGatewayModelsPayload(GATEWAY_PAYLOAD)
}

const GATEWAY_PATCH = `# profile header
- id: agent-default-model
  config:
    provider: trae-agent
    model: deepseek-v4.1-flash-1214
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      matter-gateway:
        displayName: Matter Gateway
        api: openai-completions
        baseURL: http://127.0.0.1:4320/v1
        apiKeyEnv: MATTER_GATEWAY_KEY
        models:
          ${GATEWAY_MODELS_START}
          ${GATEWAY_MODELS_END}
        defaultContextWindow: 1000000
      trae-agent:
        displayName: Trae
        api: openai-completions
        baseURL: http://127.0.0.1:4320/v1
        apiKeyEnv: MATTER_GATEWAY_KEY
        models:
          ${TRAE_MODEL_START}
          ${TRAE_MODEL_END}
        defaultContextWindow: 1000000
- id: next
  disabled: true
`

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-project-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function okFetch(expectedKey = "vk-test-key"): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    const header = new Headers(init?.headers).get("authorization")
    if (header !== `Bearer ${expectedKey}`) return new Response("unauthorized", { status: 401 })
    return new Response(JSON.stringify(GATEWAY_PAYLOAD), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
}

describe("llm-gateway-dsh-project: projection", () => {
  it("projects gateway models sorted by id with metadata and a bare trae default model", () => {
    const result = projectPatchText(GATEWAY_PATCH, gatewaySet())
    expect(result.models.map((model) => model.id)).toEqual([
      "commandcode/deepseek/deepseek-v4.1-flash",
      "trae-agent/deepseek-v4.1-flash-1214",
      "zai/glm-5.3",
    ])
    expect(result.traeModel?.id).toBe("deepseek-v4.1-flash-1214")
    expect(result.traeModel?.name).toBe("Trae CN/DeepSeek-V4.1-Flash-1214")
    expect(result.text).toContain("          - id: commandcode/deepseek/deepseek-v4.1-flash")
    expect(result.text).toContain("          - id: deepseek-v4.1-flash-1214")
    expect(result.text).toContain("            reasoningEfforts:")
  })

  it("preserves every byte outside the generated marker blocks", () => {
    const result = projectPatchText(GATEWAY_PATCH, gatewaySet())
    const preGateway = GATEWAY_PATCH.slice(0, GATEWAY_PATCH.indexOf(GATEWAY_MODELS_START))
    expect(result.text.startsWith(preGateway)).toBe(true)
    const gatewayEnd = GATEWAY_PATCH.indexOf(GATEWAY_MODELS_END) + GATEWAY_MODELS_END.length
    const traeStart = GATEWAY_PATCH.indexOf(TRAE_MODEL_START)
    const resultGatewayEnd = result.text.indexOf(GATEWAY_MODELS_END) + GATEWAY_MODELS_END.length
    const resultTraeStart = result.text.indexOf(TRAE_MODEL_START)
    expect(result.text.slice(resultGatewayEnd, resultTraeStart)).toBe(GATEWAY_PATCH.slice(gatewayEnd, traeStart))
    const postTraeMarker = GATEWAY_PATCH.indexOf(TRAE_MODEL_END)
    const postTrae = GATEWAY_PATCH.slice(postTraeMarker + TRAE_MODEL_END.length)
    expect(result.text.endsWith(postTrae)).toBe(true)
  })

  it("is idempotent when applied twice", () => {
    const first = projectPatchText(GATEWAY_PATCH, gatewaySet())
    const second = projectPatchText(first.text, gatewaySet())
    expect(second.text).toBe(first.text)
  })

  it("keeps the existing trae block when the default model is hidden from /v1/models", () => {
    const first = projectPatchText(GATEWAY_PATCH, gatewaySet())
    const hiddenDefault = parseGatewayModelsPayload({
      object: "list",
      data: GATEWAY_PAYLOAD.data.filter((model) => (
        model.id !== "trae-agent/deepseek-v4.1-flash-1214" && model.id !== "zai/glm-5.3"
      )),
    })
    const result = projectPatchText(first.text, hiddenDefault)
    expect(result.models.map((model) => model.id)).toEqual(["commandcode/deepseek/deepseek-v4.1-flash"])
    expect(result.traeModel).toBeUndefined()
    expect(result.text).toContain("          - id: commandcode/deepseek/deepseek-v4.1-flash")
    expect(result.text).not.toContain("          - id: zai/glm-5.3")
    const traeBlock = (text: string): string => text.slice(text.indexOf(TRAE_MODEL_START), text.indexOf(TRAE_MODEL_END))
    expect(traeBlock(result.text)).toBe(traeBlock(first.text))
    expect(traeBlock(result.text)).toContain("          - id: deepseek-v4.1-flash-1214")
  })

  it("still rejects a patch with a missing trae marker when the default model is hidden", () => {
    const withoutTraeMarker = GATEWAY_PATCH.replace(TRAE_MODEL_START, "# removed")
    const hiddenDefault = parseGatewayModelsPayload({
      object: "list",
      data: GATEWAY_PAYLOAD.data.filter((model) => model.id !== "trae-agent/deepseek-v4.1-flash-1214"),
    })
    expect(() => projectPatchText(withoutTraeMarker, hiddenDefault)).toThrow("缺少生成标记")
  })

  it("parses projected output as valid YAML with namespaced ids and quoted names", () => {
    const result = projectPatchText(GATEWAY_PATCH, gatewaySet())
    const parsed = parseYaml(result.text) as Array<Record<string, unknown>>
    const piAi = parsed.find((row) => row["id"] === "llm-pi-ai")
    if (piAi === undefined) throw new Error("missing llm-pi-ai provider row")
    const providers = (piAi["config"] as Record<string, unknown>)["providers"] as Record<string, unknown>
    const gateway = providers["matter-gateway"] as { models: Array<Record<string, unknown>> }
    const trae = providers["trae-agent"] as { models: Array<Record<string, unknown>> }
    expect(gateway.models.map((model) => model["id"])).toEqual([
      "commandcode/deepseek/deepseek-v4.1-flash",
      "trae-agent/deepseek-v4.1-flash-1214",
      "zai/glm-5.3",
    ])
    expect(gateway.models[0]?.["name"]).toBe("Command Code/DeepSeek: \"4.1\"")
    expect(gateway.models[0]?.["input"]).toEqual(["text", "image"])
    expect(trae.models).toEqual([
      {
        id: "deepseek-v4.1-flash-1214",
        name: "Trae CN/DeepSeek-V4.1-Flash-1214",
        contextWindow: 1000000,
        maxTokens: 128000,
        input: ["text", "image"],
        reasoningEfforts: { low: "light", high: "high", max: "extra_high" },
      },
    ])
  })

  it("omits absent metadata and rejects an empty or missing Trae catalog entry", () => {
    const projected = projectGatewayModels(gatewaySet())
    expect(projected.find((model) => model.id === "commandcode/deepseek/deepseek-v4.1-flash")).toEqual({
      id: "commandcode/deepseek/deepseek-v4.1-flash",
      name: "Command Code/DeepSeek: \"4.1\"",
      contextWindow: 1000000,
      input: ["text", "image"],
    })
    expect(() => projectTraeDefaultModel(parseGatewayModelsPayload({
      object: "list",
      data: [{ id: "zai/glm-5.3", provider: "zai", model: "glm-5.3" }],
    }))).toThrow("trae-agent/deepseek-v4.1-flash-1214")
    expect(() => renderModelList([])).not.toThrow()
    expect(renderModelList([])).toBe("")
  })

  it("projects a profile without the optional trae-agent marker block", () => {
    const minimal = [
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      matter-gateway:",
      "        models:",
      `          ${GATEWAY_MODELS_START}`,
      `          ${GATEWAY_MODELS_END}`,
      "",
    ].join("\n")
    const result = projectPatchText(minimal, gatewaySet())
    expect(result.text).toContain("          - id: zai/glm-5.3")
    expect(result.text).toContain("          - id: commandcode/deepseek/deepseek-v4.1-flash")
    expect(result.text).not.toContain(TRAE_MODEL_START)
  })

  it("rejects a patch missing a generated marker", () => {
    expect(() => projectPatchText("- id: llm-pi-ai\n", gatewaySet())).toThrow("缺少生成标记")
    expect(() => replaceGeneratedBlock(
      "models:\n  # >>> matter-gateway models (generated) >>>\n",
      GATEWAY_MODELS_START,
      GATEWAY_MODELS_END,
      [],
    )).toThrow("缺少生成结束标记")
  })
})

describe("llm-gateway-dsh-project: key resolution", () => {
  it("extracts a key from JSON, YAML refs, and plain text without preferring revoked keys", () => {
    const json = JSON.stringify({
      version: 1,
      keys: [
        { key: "vk-revoked", revokedAt: "2026-01-01T00:00:00Z", agent: "dsh" },
        { key: "vk-opencode", agent: "opencode" },
        { key: "vk-dsh", agent: "dsh" },
      ],
    })
    expect(extractKeyFromText(json, "key 文件 test.json")).toBe("vk-dsh")
    expect(extractKeyFromText(`{"key":"vk-single"}`, "key 文件 test.json")).toBe("vk-single")
    expect(extractKeyFromText("version: 1\nrefs:\n  MATTER_GATEWAY_KEY: vk-yaml\n", "test.yaml")).toBe("vk-yaml")
    expect(extractKeyFromText("  vk-plain  \n", "test.key")).toBe("vk-plain")
  })

  it("never includes key material in errors", () => {
    const secret = "vk-donotprintthissecret"
    for (const action of [
      () => extractKeyFromText("", "key 文件 /tmp/key"),
      () => extractKeyFromText(`{"keys":[{"key":"${secret}","revokedAt":"now"}]}`, "key 文件 /tmp/key"),
      () => extractKeyFromText(`{"other":"${secret}"}`, "key 文件 /tmp/key"),
      () => extractKeyFromText(`{bad ${secret}`, "key 文件 /tmp/key"),
      () => extractKeyFromText(`refs:\n  OTHER: ${secret}\n`, "key 文件 /tmp/key"),
      () => resolveProjectKey({ env: {}, keyFrom: "/tmp/key", readFile: () => { throw new Error(secret) } }),
      () => resolveProjectKey({ env: {} }),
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

  it("prefers --key-from over MATTER_GATEWAY_KEY", () => {
    expect(resolveProjectKey({
      env: { MATTER_GATEWAY_KEY: "vk-env-value" },
      keyFrom: "/tmp/key",
      readFile: () => "vk-file-value\n",
    })).toBe("vk-file-value")
    expect(resolveProjectKey({ env: { MATTER_GATEWAY_KEY: " vk-env-value " } })).toBe("vk-env-value")
  })
})

describe("llm-gateway-dsh-project: CLI check and write", () => {
  it("exits 1 on stale --check without writing, then writes and checks clean", async () => {
    const dir = makeTempDir()
    const patchPath = join(dir, "cordis.patch.yml")
    const keyPath = join(dir, "key.txt")
    writeFileSync(patchPath, GATEWAY_PATCH, { mode: 0o600 })
    writeFileSync(keyPath, "vk-test-key\n", { mode: 0o600 })
    const output: string[] = []
    const errors: string[] = []

    const stale = await runCli({
      argv: ["--patch", patchPath, "--check", "--key-from", keyPath],
      env: {},
      fetchImpl: okFetch(),
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(stale).toBe(1)
    expect(errors).toEqual([])
    expect(output.join("\n")).toContain("已过期")
    expect(readFileSync(patchPath, "utf8")).toBe(GATEWAY_PATCH)

    const written = await runCli({
      argv: ["--patch", patchPath, "--key-from", keyPath],
      env: {},
      fetchImpl: okFetch(),
      now: () => new Date(2026, 11, 24, 7, 30, 5),
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(written).toBe(0)
    expect(errors).toEqual([])
    const patched = readFileSync(patchPath, "utf8")
    expect(patched).toContain("          - id: zai/glm-5.3")
    const backup = join(dir, "cordis.patch.yml.bak-gateway-20261224-073005")
    expect(existsSync(backup)).toBe(true)
    expect(readFileSync(backup, "utf8")).toBe(GATEWAY_PATCH)

    const checkClean = await runCli({
      argv: ["--patch", patchPath, "--check", "--key-from", keyPath],
      env: {},
      fetchImpl: okFetch(),
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(checkClean).toBe(0)

    const backupsBefore = readdirSync(dir).filter((name) => name.includes(".bak-gateway-")).length
    const again = await runCli({
      argv: ["--patch", patchPath, "--key-from", keyPath],
      env: {},
      fetchImpl: okFetch(),
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(again).toBe(0)
    expect(readdirSync(dir).filter((name) => name.includes(".bak-gateway-")).length).toBe(backupsBefore)
    expect(readFileSync(patchPath, "utf8")).toBe(patched)
  })

  it("checks stale and writes when the default model is hidden, keeping the trae block", async () => {
    const dir = makeTempDir()
    const patchPath = join(dir, "cordis.patch.yml")
    const keyPath = join(dir, "key.txt")
    const initial = projectPatchText(GATEWAY_PATCH, gatewaySet()).text
    writeFileSync(patchPath, initial, { mode: 0o600 })
    writeFileSync(keyPath, "vk-test-key\n", { mode: 0o600 })
    const visible = GATEWAY_PAYLOAD.data.filter((model) => (
      model.id !== "trae-agent/deepseek-v4.1-flash-1214" && model.id !== "zai/glm-5.3"
    ))
    const fetchImpl = (async () => new Response(JSON.stringify({ object: "list", data: visible }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch
    const output: string[] = []
    const errors: string[] = []

    const stale = await runCli({
      argv: ["--patch", patchPath, "--check", "--key-from", keyPath],
      env: {},
      fetchImpl,
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(stale).toBe(1)
    expect(errors).toEqual([])
    expect(output.join("\n")).toContain("已过期")

    const written = await runCli({
      argv: ["--patch", patchPath, "--key-from", keyPath],
      env: {},
      fetchImpl,
      now: () => new Date(2026, 11, 24, 7, 31, 5),
      writeStdout: (text) => output.push(text),
      writeStderr: (text) => errors.push(text),
    })
    expect(written).toBe(0)
    expect(errors).toEqual([])
    const patched = readFileSync(patchPath, "utf8")
    expect(patched).toContain("          - id: commandcode/deepseek/deepseek-v4.1-flash")
    expect(patched).not.toContain("          - id: zai/glm-5.3")
    expect(patched).not.toContain("          - id: trae-agent/deepseek-v4.1-flash-1214")
    expect(patched).toContain("          - id: deepseek-v4.1-flash-1214")
  })

  it("accepts a credentials document for --key-from and reports errors with exit 2", async () => {
    const dir = makeTempDir()
    const patchPath = join(dir, "cordis.patch.yml")
    const credsPath = join(dir, ".credentials.yaml")
    writeFileSync(patchPath, GATEWAY_PATCH, { mode: 0o600 })
    writeFileSync(credsPath, "version: 1\nrefs:\n  MATTER_GATEWAY_KEY: vk-test-key\n", { mode: 0o600 })
    const errors: string[] = []
    const code = await runCli({
      argv: ["--patch", patchPath, "--check", "--key-from", credsPath],
      env: {},
      fetchImpl: okFetch(),
      writeStdout: () => undefined,
      writeStderr: (text) => errors.push(text),
    })
    expect(code).toBe(1)
    expect(errors).toEqual([])

    const missingMarker = join(dir, "missing.yml")
    writeFileSync(missingMarker, "- id: other\n", { mode: 0o600 })
    const missingCode = await runCli({
      argv: ["--patch", missingMarker, "--check", "--key-from", credsPath],
      env: {},
      fetchImpl: okFetch(),
      writeStdout: () => undefined,
      writeStderr: (text) => errors.push(text),
    })
    expect(missingCode).toBe(2)
    expect(errors.join("\n")).toContain("缺少生成标记")
    expect(errors.join("\n")).not.toContain("vk-test-key")
  })

  it("prints help without touching the gateway", async () => {
    const output: string[] = []
    const code = await runCli({
      argv: ["--help"],
      env: {},
      writeStdout: (text) => output.push(text),
      writeStderr: () => undefined,
    })
    expect(code).toBe(0)
    expect(output.join("\n")).toContain("--check")
  })
})
