import { describe, expect, it } from "vitest"
import { fetchTraeQuota, windowsOf } from "../src/quota.ts"
import type { TraeCredential } from "../src/credential.ts"

const TOKEN: TraeCredential = { token: "trae-token" }

describe("Trae quota", () => {
  it("maps usage summary and main pack", () => {
    expect(windowsOf({
      usage_summary: { total_amount: 1000, consumed_amount: 250 },
      user_entitlement_pack_list: [
        { display_desc: "Pro", entitlement_base_info: { quota: { credits_limit: 600 }, end_time: 1_700_000_000_000 } },
        { display_desc: "Boost", entitlement_base_info: { quota: { credits_limit: 900 }, end_time: 1_800_000_000_000 } },
      ],
    })).toEqual([
      { id: "credits", label: "Boost", unit: "credits", used: 250, limit: 1000, resetsAt: "2027-01-15T08:00:00.000Z" },
    ])
  })

  it("sends the token in both headers", async () => {
    let headers: Headers | undefined
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      headers = new Headers(init?.headers)
      return new Response(JSON.stringify({ usage_summary: { total_amount: 1, consumed_amount: 0 } }), { status: 200 })
    }) as typeof fetch

    await expect(fetchTraeQuota(TOKEN, {
      baseUrl: "https://api.trae.test",
      fetch: fetchImpl,
      timeoutMs: 1_000,
    })).resolves.toHaveLength(1)
    expect(headers?.get("Authorization")).toBe("Bearer trae-token")
    expect(headers?.get("x-ide-token")).toBe("trae-token")
  })
})
