// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { GatewayPanel } from "../src/client/GatewayPanel.tsx"
import { createTranslator } from "../src/client/locale.ts"

interface FakeState {
  readonly providers: { provider: string; displayName: string; kind: string; enabled: boolean; modelCount: number; availableCount: number; credential: string; credentialSource?: string; stale: boolean; baseURL: string | null; apiKeyEnv: string[] }[]
  readonly models: { id: string; provider: string; model: string; name: string; displayName: string; hidden: boolean; blocked: boolean; alias?: string; served: boolean; selectable: boolean; providerEnabled: boolean; inCatalog: boolean; contextWindow: number; maxTokens?: number }[]
  readonly keys: { id: string; agent: string; label: string; allow: string[]; keyHint: string; createdAt: string; revokedAt?: string }[]
}

function makeInitialState(): FakeState {
  return {
    providers: [
      { provider: "deepseek", displayName: "DeepSeek", kind: "openai", enabled: true, modelCount: 2, availableCount: 2, credential: "ready", credentialSource: "env", stale: false, baseURL: "https://api.deepseek.com/v1", apiKeyEnv: ["DEEPSEEK_API_KEY"] },
      { provider: "volcengine", displayName: "火山方舟", kind: "openai", enabled: true, modelCount: 1, availableCount: 1, credential: "ready", credentialSource: "credentials.json", stale: false, baseURL: null, apiKeyEnv: [] },
    ],
    models: [
      { id: "deepseek/deepseek-chat", provider: "deepseek", model: "deepseek-chat", name: "DeepSeek Chat", displayName: "DeepSeek Chat", hidden: false, blocked: false, served: true, selectable: true, providerEnabled: true, inCatalog: true, contextWindow: 128000, maxTokens: 8192 },
      { id: "volcengine/ark-code", provider: "volcengine", model: "ark-code", name: "Ark Code", displayName: "Ark Code", hidden: true, blocked: false, served: true, selectable: false, providerEnabled: true, inCatalog: true, contextWindow: 1024000 },
    ],
    keys: [
      { id: "GK-1", agent: "dsh", label: "dsh-gateway", allow: ["*"], keyHint: "vk-ae8fa…", createdAt: "2026-12-23T23:27:33.797Z" },
    ],
  }
}

interface Call {
  readonly method: string
  readonly url: string
  readonly body: unknown
}

function createFakeFetch() {
  const state = makeInitialState()
  const calls: Call[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString()
    const method = (init?.method ?? "GET").toUpperCase()
    const bodyText = typeof init?.body === "string" ? init.body : undefined
    let body: unknown
    if (bodyText !== undefined) {
      try { body = JSON.parse(bodyText) } catch { body = bodyText }
    }
    calls.push({ method, url, body })
    const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
    if (url.startsWith("/matter/gateway/overview")) {
      return json({
        generatedAt: "2026-12-24T00:22:45.753Z",
        providers: state.providers,
        models: state.models,
        keys: state.keys,
        usage: usagePayload(),
        cost: { days: 1, fromDay: "2026-12-24", toDay: "2026-12-24", costCny: 0, costUsd: 4261, unpriced: 59 },
        balance: balancePayload(),
      })
    }
    if (url === "/matter/gateway/models" && method === "GET") return json({ models: state.models })
    if (url.startsWith("/matter/gateway/usage")) return json({ ...usagePayload(), generatedAt: "2026-12-24T00:22:45.753Z" })
    if (url.startsWith("/matter/gateway/balance")) return json(balancePayload())
    if (url === "/matter/gateway/providers" && method === "PATCH") {
      const patch = body as { provider: string; enabled: boolean }
      const target = state.providers.find(provider => provider.provider === patch.provider)
      if (target !== undefined) (target as { enabled: boolean }).enabled = patch.enabled
      return json({ ok: true, provider: patch.provider, enabled: patch.enabled })
    }
    if (url === "/matter/gateway/catalog/refresh" && method === "POST") {
      return json({ ok: true, results: [{ provider: "deepseek", ok: true }], refreshedAt: "2026-12-24T00:30:00.000Z" })
    }
    if (url === "/matter/gateway/models" && method === "PATCH") {
      const patch = body as { provider: string; model: string; hidden?: boolean; blocked?: boolean; alias?: string }
      const target = state.models.find(model => model.provider === patch.provider && model.model === patch.model)
      if (target !== undefined) {
        const mutable = target as { hidden: boolean; blocked: boolean; alias?: string }
        if (patch.hidden !== undefined) mutable.hidden = patch.hidden
        if (patch.blocked !== undefined) mutable.blocked = patch.blocked
        if (patch.alias !== undefined) mutable.alias = patch.alias
      }
      return json({ ok: true, overlay: {} })
    }
    if (url === "/matter/gateway/keys" && method === "POST") {
      const record = { id: "GK-2", agent: "dsh", label: "", allow: ["*"], keyHint: "vk-test…", createdAt: "2026-12-24T00:31:00.000Z" }
      state.keys.push(record)
      return json({ ok: true, id: "GK-2", key: "vk-test-plaintext-key", agent: "dsh", label: "", allow: ["*"], createdAt: record.createdAt })
    }
    const deleteMatch = /^\/matter\/gateway\/keys\/(.+)$/.exec(url)
    if (deleteMatch !== null && method === "DELETE") {
      const id = decodeURIComponent(deleteMatch[1] ?? "")
      const target = state.keys.find(key => key.id === id)
      if (target !== undefined) (target as { revokedAt?: string }).revokedAt = "2026-12-24T00:32:00.000Z"
      return json({ ok: true, id })
    }
    return json({ error: { code: "not_found", message: "not found" } }, 404)
  }
  return { fetchImpl, calls, state }
}

function usagePayload() {
  return {
    fromDay: "2026-12-24", toDay: "2026-12-24", days: 1,
    totals: {
      calls: 64, ok: 56, failed: 8, stream: 54, inputTokens: 13228035, outputTokens: 113140, msSum: 942973,
      avgMs: 14734, p95Ms: 35501, costCny: 0, costUsd: 4261, unpriced: 59,
    },
    firstByte: { avgMs: 4273, p95Ms: 6710 },
    byCode: { ok: 56, rate_limited: 4 },
    byProvider: [{ key: "deepseek", calls: 64, ok: 56, failed: 8, inputTokens: 13228035, outputTokens: 113140, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byModel: [{ key: "deepseek-chat", calls: 64, ok: 56, failed: 8, inputTokens: 13228035, outputTokens: 113140, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byAgent: [{ key: "dsh", calls: 64, ok: 56, failed: 8, inputTokens: 13228035, outputTokens: 113140, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byDay: [{ day: "2026-12-24", calls: 64, ok: 56, failed: 8 }],
  }
}

function balancePayload() {
  return {
    checkedAt: "2026-12-24T00:22:45.753Z",
    providers: [
      { provider: "deepseek", displayName: "DeepSeek", available: true, currency: "CNY", remaining: 47.82, windows: [{ id: "CNY", label: "Balance CNY", unit: "money", currency: "CNY", remaining: 47.82 }] },
      { provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter", error: "no balance adapter for provider volcengine", windows: [] },
    ],
  }
}

const mounted: { root: Root; container: HTMLDivElement }[] = []
afterEach(() => {
  for (const item of mounted.splice(0)) {
    act(() => { item.root.unmount() })
    item.container.remove()
  }
})

async function flush(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
}

async function render(fetchImpl: typeof fetch): Promise<HTMLDivElement> {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  const t = createTranslator()
  await act(async () => {
    root.render(createElement(GatewayPanel, { t, fetchImpl }))
  })
  await flush()
  await flush()
  return container
}

function click(element: Element | null): void {
  if (element === null) throw new Error("element not found")
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
}

describe("GatewayPanel", () => {
  it("loads overview, providers, keys, usage and balance from the proxy", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    expect(fake.calls.map(call => call.url).sort()).toEqual([
      "/matter/gateway/balance",
      "/matter/gateway/models",
      "/matter/gateway/overview?days=1",
      "/matter/gateway/usage?days=1",
    ])
    expect(container.querySelectorAll("[data-gateway-provider]")).toHaveLength(2)
    expect(container.textContent).toContain("DeepSeek")
    expect(container.textContent).toContain("火山方舟")
    expect(container.textContent).toContain("DEEPSEEK_API_KEY")
    expect(container.textContent).toContain("USD 0.004261")

    await act(async () => {
      click(container.querySelector('[data-gateway-tab="usage"]'))
    })
    await flush()
    expect(container.textContent).toContain("今日")
    expect(container.textContent).toContain("64")
    expect(container.textContent).toContain("CNY 47.82")
    expect(container.querySelector("[data-gateway-day-chart]")).not.toBeNull()
    expect(container.querySelector("[data-gateway-usage-table=provider]")).not.toBeNull()
  })

  it("toggles a provider, refreshes catalog and refetches overview after each action", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const overviewBefore = fake.calls.filter(call => call.url.startsWith("/matter/gateway/overview")).length

    await act(async () => {
      click(container.querySelector('[data-gateway-provider-toggle="deepseek"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const patch = fake.calls.find(call => call.url === "/matter/gateway/providers")
    expect(patch).toMatchObject({ method: "PATCH", body: { provider: "deepseek", enabled: false } })
    expect(fake.calls.filter(call => call.url.startsWith("/matter/gateway/overview")).length).toBeGreaterThan(overviewBefore)
    expect(container.querySelector('[data-gateway-provider="deepseek"]')?.textContent).toContain("已停用")

    await act(async () => {
      click(container.querySelector("[data-gateway-refresh-catalog]"))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/catalog/refresh")).toMatchObject({ method: "POST", body: {} })
  })

  it("edits hidden/blocked/alias in the model catalog", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    expect(container.querySelectorAll("[data-gateway-model]")).toHaveLength(2)
    const hover = container.querySelector('[data-gateway-model-hover="deepseek/deepseek-chat"]')
    expect(hover?.textContent).toContain("hidden: 否")
    expect(hover?.textContent).toContain("上下文 128,000")

    await act(async () => {
      click(container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]'))
    })
    const detail = container.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')
    expect(detail).not.toBeNull()
    expect(detail?.getAttribute("role")).toBe("dialog")
    expect(detail?.textContent).toContain("模型详情")
    expect(detail?.textContent).toContain("DeepSeek Chat")
    expect(detail?.textContent).toContain("deepseek/deepseek-chat")
    expect(detail?.textContent).toContain("上下文 128,000")
    expect(detail?.textContent).toContain("served: 是")
    expect(detail?.textContent).toContain("供应商启用：是")
    await act(async () => {
      click(container.querySelector('[data-gateway-model-detail-close="deepseek/deepseek-chat"]'))
    })
    expect(container.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')).toBeNull()

    const hiddenToggle = container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"]')
    expect(hiddenToggle?.getAttribute("role")).toBe("switch")
    expect(hiddenToggle?.getAttribute("aria-checked")).toBe("false")
    await act(async () => {
      click(hiddenToggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { hidden?: boolean }).hidden === true)).toBeDefined()

    await act(async () => {
      click(container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]'))
    })
    const aliasDetail = container.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')
    const preview = aliasDetail?.querySelector("input")
    expect(preview).not.toBeNull()
    await act(async () => {
      const input = preview as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "日常")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      click(container.querySelector('[data-gateway-save-alias="deepseek/deepseek-chat"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { alias?: string }).alias === "日常")).toBeDefined()
  })

  it("toggles all models of a provider from the group switch in the model catalog", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const toggle = container.querySelector('[data-gateway-group-toggle="deepseek"]')
    expect(toggle?.getAttribute("role")).toBe("switch")
    expect(toggle?.getAttribute("aria-checked")).toBe("true")
    await act(async () => {
      click(toggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/providers" && call.method === "PATCH")).toMatchObject({
      body: { provider: "deepseek", enabled: false },
    })
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"]')?.getAttribute("aria-checked")).toBe("false")
  })

  it("issues a key with one-time plaintext in a dialog and revokes it without storage writes", async () => {
    const fake = createFakeFetch()
    const storageWrites: string[] = []
    const originalSetItem = Storage.prototype.setItem
    Storage.prototype.setItem = function setItem(key: string, value: string) {
      storageWrites.push(`${key}=${value}`)
      return originalSetItem.call(this, key, value)
    }
    try {
      const container = await render(fake.fetchImpl)
      await act(async () => { click(container.querySelector('[data-gateway-tab="keys"]')) })
      await flush()
      expect(container.querySelector('[data-gateway-key="GK-1"]')).not.toBeNull()

      await act(async () => {
        const form = container.querySelector("form")
        form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(fake.calls.find(call => call.url === "/matter/gateway/keys" && call.method === "POST")).toMatchObject({
        body: { agent: "dsh", label: "", allow: ["*"] },
      })
      const dialog = container.querySelector("[data-gateway-issued-key]")
      expect(dialog).not.toBeNull()
      expect(dialog?.textContent).toContain("明文密钥只显示一次")
      const secretInput = dialog?.querySelector("input")
      expect((secretInput as HTMLInputElement).value).toBe("vk-test-plaintext-key")
      expect(container.textContent).toContain("GK-2")
      expect(document.body.innerHTML).not.toContain("localStorage")
      expect(storageWrites).toEqual([])

      await act(async () => {
        click(dialog?.querySelector("button") ?? null)
      })
      expect(container.querySelector("[data-gateway-issued-key]")).toBeNull()
      expect(container.innerHTML).not.toContain("vk-test-plaintext-key")

      await act(async () => {
        click(container.querySelector('[data-gateway-revoke="GK-2"]'))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(fake.calls.find(call => call.url === "/matter/gateway/keys/GK-2" && call.method === "DELETE")).toBeDefined()
      expect(container.querySelector('[data-gateway-key="GK-2"]')?.textContent).toContain("已吊销")
      expect(storageWrites).toEqual([])
    } finally {
      Storage.prototype.setItem = originalSetItem
    }
  })

  it("shows sanitized errors without leaking keys", async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({
      error: { code: "invalid_request", message: "bad vk-1234567890abcdef Bearer top-secret" },
    }), { status: 400, headers: { "content-type": "application/json" } })
    const container = await render(fetchImpl)
    const alert = container.querySelector('[data-gateway-error]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).not.toContain("vk-1234567890abcdef")
    expect(alert?.textContent).not.toContain("top-secret")
  })
})
