import { describe, expect, it } from "vitest"
import { fetchQoderQuota, windowsOf } from "../src/quota.ts"
import type { QoderCredential } from "../src/credential.ts"

const CREDENTIAL: QoderCredential = {
  userID: "u-1",
  token: "dt-test-token",
  machineID: "0123456789abcdef-machine",
}

describe("Qoder quota", () => {
  it("normalizes plan, add-on, and dedicated windows", () => {
    const windows = windowsOf({
      userQuota: { total: 100, used: 25, remaining: 75, percentage: 0.25, unit: "credits" },
      addOnQuota: { total: 20, used: 5, remaining: 15, percentage: 0.25, unit: "credits" },
      dedicatedResourcePackages: [{ name: "Qwen", total: 10, used: 1, remaining: 9, unit: "tokens" }],
      expiresAt: 1_700_000_000_000,
    })

    expect(windows).toEqual([
      { id: "plan", label: "计划额度", unit: "credits", used: 25, limit: 100, resetsAt: "2023-11-14T22:13:20.000Z" },
      { id: "addon", label: "加油包", unit: "credits", used: 5, limit: 20, resetsAt: "2023-11-14T22:13:20.000Z" },
      { id: "dedicated-1", label: "Qwen", unit: "tokens", used: 1, limit: 10, resetsAt: "2023-11-14T22:13:20.000Z" },
    ])
  })

  it("reads quota with a Bearer token", async () => {
    let authorization: string | null = null
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get("Authorization")
      return new Response(JSON.stringify({ userQuota: { total: 1, used: 0, unit: "credits" } }), { status: 200 })
    }) as typeof fetch

    await expect(fetchQoderQuota(CREDENTIAL, {
      baseUrl: "https://openapi.qoder.com.cn",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).resolves.toHaveLength(1)
    expect(authorization).toBe("Bearer dt-test-token")
  })

  it("reports an authentication failure", async () => {
    const fetchImpl = (async () => new Response("bad token", { status: 401 })) as typeof fetch

    await expect(fetchQoderQuota(CREDENTIAL, {
      baseUrl: "https://openapi.qoder.com.cn",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).rejects.toMatchObject({ failure: { code: "AUTH", status: 401 } })
  })
})
