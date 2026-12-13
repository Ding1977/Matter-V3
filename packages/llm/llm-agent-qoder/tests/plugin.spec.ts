import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { LlmAgentService } from "@matter/llm-agent"
import { FakeAgentRuntime } from "@matter/llm-agent/testing"
import { apply } from "../src/plugin.ts"

const MACHINE = "0123456789abcdef-machine"
const ENCRYPTED = "jq0S9gSC/5Wiw9Qhq4rL1OrI0vKMkoW/IwwcZ/HWQ9ylInpdz27dUP6iX8imVW1EEaTJ0Ne5gVYVf6NsBiUE4nHDsXSYXxPbsCfyp56591s0CR2uPg3dXUFjHjdlrNJS3TUs5pjDg/MmJlzyaQrYgA=="

const dirs: string[] = []

function configDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "qoder-plugin-"))
  dirs.push(dir)
  const auth = join(dir, ".auth")
  mkdirSync(auth)
  writeFileSync(join(auth, "machine_id"), MACHINE)
  writeFileSync(join(auth, "user"), ENCRYPTED)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const fetchImpl = (async () => new Response(JSON.stringify({
  chat: [{ key: "qmodel", display_name: "Qmodel" }],
}), { status: 200 })) as typeof fetch

describe("Qoder host plugin", () => {
  it("registers the route through the agent registry", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const disposers: (() => void)[] = []

    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
      effect: (effect) => disposers.push(effect()),
    }, {
      configDir: configDir(),
      fetch: fetchImpl,
      baseUrl: "https://gateway.test",
      openApiBaseUrl: "https://openapi.test",
    })

    const service = provided.get("llmAgent")
    expect(service).toBeDefined()
    expect(runtime.registered()).toEqual(["qoder-agent"])
    expect(service?.listUpstreams()[0]).toMatchObject({ provider: "qoder-agent", registered: true })
    disposers[0]()
    expect(runtime.registered()).toEqual([])
  })

  it("observes without registering in shadow mode", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
    }, {
      configDir: configDir(),
      fetch: fetchImpl,
      baseUrl: "https://gateway.test",
      mode: "shadow",
    })

    expect(runtime.registered()).toEqual([])
    expect(provided.get("llmAgent")?.listUpstreams()[0]).toMatchObject({ registered: false, credential: "ready", catalog: "ready" })
  })
})
