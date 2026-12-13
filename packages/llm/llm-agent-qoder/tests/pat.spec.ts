import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { QoderUpstream } from "../src/upstream.ts"
import { resolveQoderPat } from "../src/pat.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("Qoder PAT exchange", () => {
  it("accepts a direct jt- token without a network call", async () => {
    let called = false
    const fetchImpl = (async () => {
      called = true
      return new Response("{}")
    }) as typeof fetch

    await expect(resolveQoderPat("jt-test", {
      baseUrl: "https://openapi.test",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).resolves.toEqual({ credential: { userID: "", token: "jt-test", machineID: "" } })
    expect(called).toBe(false)
  })

  it("exchanges a pt- token for a job token", async () => {
    let body: string | undefined
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      body = String(init?.body)
      return new Response(JSON.stringify({
        token: "jt-exchanged",
        expires_at: "2026-12-14T00:00:00.000Z",
      }), { status: 200 })
    }) as typeof fetch

    const result = await resolveQoderPat("pt-test", {
      baseUrl: "https://openapi.test",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })

    expect(result.credential.token).toBe("jt-exchanged")
    expect(JSON.parse(body ?? "{}")).toEqual({ personal_token: "pt-test", machine_id: "" })
  })

  it("maps an exchange 401 to AUTH", async () => {
    const fetchImpl = (async () => new Response("bad token", { status: 401 })) as typeof fetch

    await expect(resolveQoderPat("pt-test", {
      baseUrl: "https://openapi.test",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).rejects.toMatchObject({ failure: { code: "AUTH", status: 401 } })
  })
})

describe("QoderUpstream with a PAT", () => {
  it("exchanges once and reuses the job token for catalog and quota", async () => {
    let exchanges = 0
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes("/jobToken/exchange")) {
        exchanges += 1
        return new Response(JSON.stringify({ token: "jt-exchanged" }), { status: 200 })
      }
      if (url.includes("/model/list")) {
        return new Response(JSON.stringify({ chat: [{ key: "qmodel", display_name: "Qmodel" }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ userQuota: { total: 1, used: 0 } }), { status: 200 })
    }) as typeof fetch
    const dir = mkdtempSync(join(tmpdir(), "qoder-pat-"))
    dirs.push(dir)
    const upstream = new QoderUpstream({
      configDir: dir,
      personalAccessToken: "pt-test",
      fetch: fetchImpl,
      baseUrl: "https://gateway.test",
      openApiBaseUrl: "https://openapi.test",
    })
    const account = upstream.pool.accounts()[0]

    await expect(upstream.listModels(account)).resolves.toHaveLength(1)
    await expect(upstream.quota(account)).resolves.toHaveLength(1)
    expect(exchanges).toBe(1)
  })
})
