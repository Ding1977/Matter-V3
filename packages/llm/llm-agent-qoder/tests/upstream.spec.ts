import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { AgentChatCall, AgentDelta } from "@matter/llm-agent"
import { QoderUpstream } from "../src/upstream.ts"

const MACHINE = "0123456789abcdef-machine"
const ENCRYPTED = "jq0S9gSC/5Wiw9Qhq4rL1OrI0vKMkoW/IwwcZ/HWQ9ylInpdz27dUP6iX8imVW1EEaTJ0Ne5gVYVf6NsBiUE4nHDsXSYXxPbsCfyp56591s0CR2uPg3dXUFjHjdlrNJS3TUs5pjDg/MmJlzyaQrYgA=="

const dirs: string[] = []

function configDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "qoder-upstream-"))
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

function request(): AgentChatCall {
  return {
    request: {
      model: "qmodel",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    },
    images: new Map(),
  }
}

function sse(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode([
        `data:${JSON.stringify({ body: JSON.stringify({ choices: [{ delta: { content: "hi" } }] }) })}`,
        `data:${JSON.stringify({ body: JSON.stringify({ choices: [{ finish_reason: "stop" }] }) })}`,
        "data:[DONE]",
      ].join("\n")))
      controller.close()
    },
  })
}

describe("QoderUpstream", () => {
  it("lists models, streams deltas, and reads quota through injected fetch", async () => {
    const seen: { chat?: Headers } = {}
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/model/list")) {
        return new Response(JSON.stringify({ chat: [{ key: "qmodel", display_name: "Qmodel" }] }), { status: 200 })
      }
      if (url.includes("/quota/usage")) {
        return new Response(JSON.stringify({ userQuota: { total: 10, used: 2, unit: "credits" } }), { status: 200 })
      }
      seen.chat = new Headers(init?.headers)
      return new Response(sse(), { status: 200 })
    }) as typeof fetch
    const upstream = new QoderUpstream({
      configDir: configDir(),
      fetch: fetchImpl,
      baseUrl: "https://gateway.test",
      openApiBaseUrl: "https://openapi.test",
    })
    const account = upstream.pool.accounts()[0]

    await expect(upstream.listModels(account)).resolves.toMatchObject([{ id: "qmodel", name: "Qmodel" }])
    const deltas: AgentDelta[] = []
    for await (const delta of upstream.stream(request(), account)) deltas.push(delta)
    expect(deltas).toEqual([
      { kind: "text", index: 0, text: "hi" },
      { kind: "end", reason: "stop" },
    ])
    expect(seen.chat?.get("X-Model-Key")).toBe("qmodel")
    expect(seen.chat?.get("Authorization")).toMatch(/^Bearer COSY\./)
    await expect(upstream.quota(account)).resolves.toHaveLength(1)
  })

  it("refuses to call the network without a local credential", async () => {
    const dir = mkdtempSync(join(tmpdir(), "qoder-no-credential-"))
    dirs.push(dir)
    const upstream = new QoderUpstream({ configDir: dir })

    await expect(upstream.listModels(upstream.pool.accounts()[0])).rejects.toMatchObject({
      failure: { code: "MISSING_CREDENTIAL" },
    })
  })

  it("maps a chat HTTP failure to its status", async () => {
    const fetchImpl = (async () => new Response("expired", { status: 401 })) as typeof fetch
    const upstream = new QoderUpstream({
      configDir: configDir(),
      fetch: fetchImpl,
      baseUrl: "https://gateway.test",
    })

    await expect(async () => {
      const account = upstream.pool.accounts()[0]
      for await (const _delta of upstream.stream(request(), account)) {
        // consume
      }
    }).rejects.toMatchObject({ failure: { code: "AUTH", status: 401 } })
  })

})
