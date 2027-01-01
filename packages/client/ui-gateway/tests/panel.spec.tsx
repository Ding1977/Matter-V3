// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { GatewayPanel } from "../src/client/GatewayPanel.tsx"
import { createTranslator } from "../src/client/locale.ts"

/** jsdom has no ResizeObserver; DSH Tooltip and other primitives observe their bubbles. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (globalThis.ResizeObserver === undefined) {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver
}

interface FakeState {
  readonly providers: { provider: string; displayName: string; kind: string; enabled: boolean; modelCount: number; availableCount: number; credential: string; credentialSource?: string; stale: boolean; baseURL: string | null; apiKeyEnv: string[] }[]
  readonly models: { id: string; provider: string; model: string; name: string; displayName: string; hidden: boolean; blocked: boolean; alias?: string; served: boolean; selectable: boolean; providerEnabled: boolean; inCatalog: boolean; contextWindow: number; maxTokens?: number; reasoning_efforts?: Record<string, string | null>; commercial?: unknown }[]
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
      { id: "deepseek/deepseek-reasoner", provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner", displayName: "DeepSeek Reasoner", hidden: false, blocked: false, served: true, selectable: true, providerEnabled: true, inCatalog: true, contextWindow: 128000 },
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

function createFakeFetch(options: { readonly balance?: unknown; readonly usage?: Record<string, unknown> } = {}) {
  const state = makeInitialState()
  const calls: Call[] = []
  const balance = options.balance ?? balancePayload()
  const usage = () => ({ ...usagePayload(), ...(options.usage ?? {}) })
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
    if (url.startsWith("/matter/gateway/bootstrap")) {
      return json({
        generatedAt: "2026-12-24T00:22:45.753Z",
        providers: state.providers,
        models: state.models,
        keys: state.keys,
        usage: usage(),
        cost: { days: 1, fromDay: "2026-12-24", toDay: "2026-12-24", costCny: 0, costUsd: 4261, unpriced: 59 },
      })
    }
    if (url.startsWith("/matter/gateway/overview")) {
      return json({
        generatedAt: "2026-12-24T00:22:45.753Z",
        providers: state.providers,
        models: state.models,
        keys: state.keys,
        usage: usage(),
        cost: { days: 1, fromDay: "2026-12-24", toDay: "2026-12-24", costCny: 0, costUsd: 4261, unpriced: 59 },
        balance,
      })
    }
    if (url === "/matter/gateway/providers" && method === "GET") return json({ providers: state.providers })
    if (url === "/matter/gateway/keys" && method === "GET") return json({ keys: state.keys })
    if (url === "/matter/gateway/models" && method === "GET") return json({ models: state.models })
    if (url.startsWith("/matter/gateway/usage")) return json({ ...usage(), generatedAt: "2026-12-24T00:22:45.753Z" })
    if (url.startsWith("/matter/gateway/balance")) return json(balance)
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
      const patch = body as { provider: string; model?: string; models?: string[]; hidden?: boolean; blocked?: boolean; alias?: string }
      const targets = state.models.filter(model => model.provider === patch.provider
        && (patch.models !== undefined ? patch.models.includes(model.model) : model.model === patch.model))
      for (const target of targets) {
        const mutable = target as { hidden: boolean; blocked: boolean; alias?: string }
        if (patch.hidden !== undefined) mutable.hidden = patch.hidden
        if (patch.blocked !== undefined) mutable.blocked = patch.blocked
        if (patch.alias !== undefined) mutable.alias = patch.alias
      }
      return json(patch.models === undefined ? { ok: true, overlay: {} } : { ok: true, updated: targets.length })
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
      calls: 64, ok: 56, failed: 8, stream: 54, inputTokens: 113095905, outputTokens: 2777380, msSum: 942973,
      avgMs: 14734, p95Ms: 35501, costCny: 0, costUsd: 4261, unpriced: 59,
    },
    firstByte: { avgMs: 4273, p95Ms: 6710 },
    byCode: { ok: 56, rate_limited: 4, upstream_auth_failed: 2, custom_code: 2 },
    byProvider: [{ key: "deepseek", calls: 64, ok: 56, failed: 8, inputTokens: 113095905, outputTokens: 2777380, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byModel: [{ key: "deepseek-chat", calls: 64, ok: 56, failed: 8, inputTokens: 113095905, outputTokens: 2777380, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byAgent: [{ key: "dsh", calls: 64, ok: 56, failed: 8, inputTokens: 113095905, outputTokens: 2777380, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 }],
    byDay: [{ day: "2026-12-24", calls: 64, ok: 56, failed: 8 }],
    byHour: Array.from({ length: 24 }, (_, index) => {
      const hour = `2026-12-24T${String(index).padStart(2, "0")}:00`
      if (index === 14) return { hour, calls: 60, ok: 52, failed: 8 }
      if (index === 15) return { hour, calls: 4, ok: 4, failed: 0 }
      return { hour, calls: 0, ok: 0, failed: 0 }
    }),
  }
}

function balancePayload() {
  return {
    checkedAt: "2026-12-24T00:22:45.753Z",
    providers: [
      { provider: "deepseek", displayName: "DeepSeek", billingMode: "payg", available: true, currency: "CNY", remaining: 47.82, windows: [{ id: "CNY", label: "Balance CNY", unit: "money", currency: "CNY", remaining: 47.82 }] },
      { provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter", error: "no balance adapter for provider volcengine", windows: [] },
    ],
  }
}

function opencodeGoBalancePayload() {
  return {
    checkedAt: "2026-12-24T00:22:45.753Z",
    providers: [
      {
        provider: "opencode-go",
        displayName: "OpenCode Go",
        billingMode: "plan",
        available: true,
        remaining: 60,
        total: 100,
        used: 40,
        windows: [
          { id: "5h", label: "5h", unit: "percent", remaining: 60, total: 100, used: 40, resetsAt: "2026-12-24T05:00:00.000Z" },
          { id: "week", label: "week", unit: "percent", remaining: 90, total: 100, used: 10, resetsAt: "2026-12-29T00:00:00.000Z" },
          { id: "month", label: "month", unit: "percent", remaining: 100, total: 100, used: 0 },
        ],
      },
    ],
  }
}

function minimaxBalancePayload() {
  return {
    checkedAt: "2026-12-24T00:22:45.753Z",
    providers: [
      {
        provider: "minimax",
        displayName: "MiniMax",
        available: true,
        remaining: 80,
        total: 100,
        used: 20,
        resetsAt: "2026-12-25T01:00:00.000Z",
        windows: [
          { id: "5h", label: "5h", unit: "percent", remaining: 80, total: 100, used: 20, resetsAt: "2026-12-25T01:00:00.000Z" },
          { id: "week", label: "Week", unit: "percent", remaining: 60, total: 100, used: 40, resetsAt: "2026-12-29T00:00:00.000Z" },
        ],
      },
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

function kvField(scope: Element, label: string): string | undefined {
  const row = [...scope.querySelectorAll("dl > div")].find(candidate => candidate.querySelector("dt")?.textContent === label)
  return row?.querySelector("dd")?.textContent ?? undefined
}

describe("GatewayPanel", () => {
  it("loads overview, providers, keys, usage and balance from the proxy", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    expect(fake.calls.map(call => call.url).sort()).toEqual([
      "/matter/gateway/balance",
      "/matter/gateway/keys",
      "/matter/gateway/models",
      "/matter/gateway/providers",
      "/matter/gateway/usage?days=1",
    ])
    expect(container.querySelectorAll("[data-gateway-provider]")).toHaveLength(2)
    expect(container.textContent).toContain("DeepSeek")
    expect(container.textContent).toContain("火山方舟")
    const deepseekCard = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    expect(deepseekCard.textContent).not.toContain("凭据就绪")
    expect(deepseekCard.querySelector('[data-gateway-provider-toggle="deepseek"]')?.textContent).toBe("已启用")
    expect(container.textContent).toContain("实际费用")

    await act(async () => {
      click(container.querySelector('[data-gateway-tab="usage"]'))
    })
    await flush()
    expect(container.textContent).toContain("今日")
    expect(container.textContent).toContain("按小时调用量")
    expect(container.textContent).toContain("64")
    expect(container.textContent).toContain("CNY 47.82")
    // Token 统计卡与表格都用 M/B 紧凑单位，原数字放在 title 里供对照。
    expect(container.querySelector('strong[title="113,095,905"]')?.textContent).toBe("113.1M")
    expect(container.textContent).toContain("输出 Token 2.8M")
    expect(container.querySelector('[data-gateway-usage-table="provider"] td[title="113,095,905"]')?.textContent).toBe("113.1M")
    expect(container.querySelector('[data-gateway-usage-table="provider"] td[title="2,777,380"]')?.textContent).toBe("2.8M")
    // 失败原因只列非 ok 结果码：已知码翻译，未知码原文兜底。
    const codesRow = container.querySelector("[data-gateway-usage-codes]") as HTMLElement
    expect(codesRow).not.toBeNull()
    expect(codesRow.getAttribute("aria-label")).toBe("失败原因")
    expect(codesRow.querySelector('[data-gateway-usage-code="rate_limited"]')?.textContent).toBe("上游限流4")
    expect(codesRow.querySelector('[data-gateway-usage-code="upstream_auth_failed"]')?.textContent).toBe("上游鉴权失败2")
    expect(codesRow.querySelector('[data-gateway-usage-code="custom_code"]')?.textContent).toBe("custom_code2")
    expect(codesRow.textContent).not.toContain("ok")
    expect(codesRow.textContent).not.toContain("成功")
    const chart = container.querySelector("[data-gateway-hour-chart]")
    expect(chart).not.toBeNull()
    expect(chart?.getAttribute("aria-label")).toBe("按小时调用量柱状图")
    expect(chart?.querySelectorAll("[data-gateway-hour-bar]")).toHaveLength(24)
    const bar = container.querySelector('[data-gateway-hour-bar="2026-12-24T14:00"]')
    expect(bar?.querySelector("title")?.textContent).toBe("2026-12-24 14:00：60 次调用，52 成功，8 失败")
    expect(chart?.querySelectorAll("text")).toHaveLength(5)
    expect(container.querySelector("[data-gateway-usage-table=provider]")).not.toBeNull()

    await act(async () => {
      click(container.querySelector('[data-gateway-days="7"]'))
    })
    await flush()
    expect(container.querySelector('[data-gateway-days="7"]')?.getAttribute("aria-pressed")).toBe("true")
    expect(fake.calls.some(call => call.url === "/matter/gateway/usage?days=7")).toBe(true)
    expect(container.querySelector("[data-gateway-hour-chart]")).toBeNull()
    expect(container.textContent).toContain("按天调用量")
    const dayChart = container.querySelector("[data-gateway-day-chart]")
    expect(dayChart).not.toBeNull()
    expect(dayChart?.getAttribute("aria-label")).toBe("按天调用量柱状图")
    expect(dayChart?.querySelectorAll("[data-gateway-day-bar]")).toHaveLength(1)
    expect(dayChart?.querySelector('[data-gateway-day-bar="2026-12-24"] title')?.textContent).toBe("2026-12-24：64 次调用，56 成功，8 失败")
    expect(dayChart?.querySelector("text")?.textContent).toBe("12-24")

    await act(async () => {
      click(container.querySelector('[data-gateway-days="1"]'))
    })
    await flush()
    expect(container.querySelector("[data-gateway-hour-chart]")).not.toBeNull()
    expect(container.querySelector("[data-gateway-day-chart]")).toBeNull()
    expect(container.textContent).toContain("按小时调用量")
  })

  it("hides the failure-reason row when every call in the window succeeded", async () => {
    const fake = createFakeFetch({ usage: { byCode: { ok: 56 } } })
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="usage"]')) })
    await flush()
    expect(container.querySelector("[data-gateway-usage-codes]")).toBeNull()
    expect(container.textContent).not.toContain("失败原因")
  })

  it("toggles a provider, refreshes catalog and refetches overview after each action", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const overviewBefore = fake.calls.filter(call => call.url === "/matter/gateway/providers" && call.method === "GET").length

    await act(async () => {
      click(container.querySelector('[data-gateway-provider-toggle="deepseek"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const patch = fake.calls.find(call => call.url === "/matter/gateway/providers" && call.method === "PATCH")
    expect(patch).toMatchObject({ method: "PATCH", body: { provider: "deepseek", enabled: false } })
    expect(fake.calls.filter(call => call.url === "/matter/gateway/providers" && call.method === "GET").length).toBeGreaterThan(overviewBefore)
    // The default "已启用" filter now hides a provider switched to disabled.
    expect(container.querySelector('[data-gateway-provider="deepseek"]')).toBeNull()
    await act(async () => {
      click(container.querySelector('[data-gateway-provider-filter-group="disabled"]'))
    })
    const disabledCard = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    expect(disabledCard.querySelector('[data-gateway-provider-toggle="deepseek"]')?.textContent).toBe("已停用")
    expect(disabledCard.querySelector("[data-gateway-provider-status-dot]")).not.toBeNull()
    expect(disabledCard.textContent?.match(/已停用/g) ?? []).toHaveLength(1)

    await act(async () => {
      click(container.querySelector("[data-gateway-refresh-catalog]"))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/catalog/refresh")).toMatchObject({ method: "POST", body: {} })
  })

  it("toggles model visibility, hint and alias", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    expect(container.querySelectorAll("[data-gateway-model]")).toHaveLength(3)
    const hover = container.querySelector('[data-gateway-model-hover="deepseek/deepseek-chat"]')
    expect(hover?.textContent).toContain("提供商")
    expect(hover?.textContent).toContain("上下文")
    expect(hover?.textContent).toContain("图像")
    expect(hover?.textContent).toContain("推理")
    expect(hover?.textContent).toContain("工具")
    expect(container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]')?.getAttribute("aria-describedby")).toBeNull()
    expect(container.querySelector('[data-gateway-toggle-blocked]')).toBeNull()

    await act(async () => {
      click(container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]'))
    })
    const detail = document.body.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')
    expect(detail).not.toBeNull()
    const dialog = detail?.closest('[role="dialog"]')
    expect(dialog?.getAttribute("aria-modal")).toBe("true")
    expect(dialog?.getAttribute("aria-label")).toBe("模型详情")
    expect(detail?.querySelectorAll("h2, h3")).toHaveLength(1)
    expect(detail?.querySelectorAll('[data-gateway-model-detail-close="deepseek/deepseek-chat"]')).toHaveLength(1)
    expect([...(dialog?.querySelectorAll("button") ?? [])].filter(button => button.textContent?.trim() === "关闭")).toHaveLength(1)
    expect(detail?.textContent).toContain("DeepSeek Chat")
    expect(detail?.textContent).toContain("deepseek/deepseek-chat")
    expect(detail?.textContent).toContain("上下文 128,000")
    expect(detail?.textContent).toContain("served: 是")
    expect(detail?.textContent).toContain("供应商启用：是")
    expect(detail?.textContent).toContain("开启后出现在网关模型列表，关闭后从列表移除，不拒绝调用。")
    expect(detail?.textContent).not.toContain("403 model_not_allowed")
    expect(detail?.querySelectorAll('[role="switch"]')).toHaveLength(1)
    expect(detail?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true")
    await act(async () => {
      click(document.body.querySelector('[data-gateway-model-detail-close="deepseek/deepseek-chat"]'))
    })
    expect(document.body.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')).toBeNull()

    const hiddenToggle = container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')
    expect(hiddenToggle?.getAttribute("role")).toBe("switch")
    expect(hiddenToggle?.getAttribute("aria-checked")).toBe("true")
    expect(hiddenToggle?.getAttribute("aria-label")).toBe("隐藏 deepseek/deepseek-chat")
    // No native title on the switch or its anchor: the DSH Tooltip is the only hint.
    expect(hiddenToggle?.getAttribute("title")).toBeNull()
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"]')?.parentElement?.getAttribute("title")).toBeNull()
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"]')?.textContent).toBe("")
    await act(async () => {
      click(hiddenToggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const hidePatch = fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { hidden?: boolean }).hidden === true)
    expect(hidePatch).toMatchObject({ body: { provider: "deepseek", model: "deepseek-chat", hidden: true } })
    expect(hidePatch?.body).not.toHaveProperty("blocked", true)
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false")
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')?.getAttribute("aria-label")).toBe("取消隐藏 deepseek/deepseek-chat")

    await act(async () => {
      click(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const showPatch = fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { model?: string; hidden?: boolean }).model === "deepseek-chat" && (call.body as { hidden?: boolean }).hidden === false)
    expect(showPatch).toMatchObject({ body: { provider: "deepseek", model: "deepseek-chat", hidden: false, blocked: false } })
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")

    await act(async () => {
      click(container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]'))
    })
    const aliasDetail = document.body.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')
    const preview = aliasDetail?.querySelector("input")
    expect(preview).not.toBeNull()
    await act(async () => {
      const input = preview as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "日常")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      click(document.body.querySelector('[data-gateway-save-alias="deepseek/deepseek-chat"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { alias?: string }).alias === "日常")).toBeDefined()
  })

  it("shows legacy blocked-only models as hidden and restores both flags", async () => {
    const fake = createFakeFetch()
    const legacy = fake.state.models.find(model => model.id === "deepseek/deepseek-chat")
    expect(legacy).toBeDefined()
    if (legacy !== undefined) (legacy as { hidden: boolean; blocked: boolean }).blocked = true
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const toggle = container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')
    expect(toggle?.getAttribute("aria-checked")).toBe("false")
    expect(toggle?.getAttribute("aria-label")).toBe("取消隐藏 deepseek/deepseek-chat")
    await act(async () => {
      click(toggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { model?: string }).model === "deepseek-chat"))
      .toMatchObject({ body: { hidden: false, blocked: false } })
    expect(container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")
  })

  it("toggles every model of a provider from the group switch in the model catalog", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const toggle = container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')
    expect(toggle?.getAttribute("role")).toBe("switch")
    expect(toggle?.getAttribute("aria-checked")).toBe("true")
    expect(toggle?.getAttribute("aria-label")).toBe("全部隐藏 DeepSeek 的模型")
    expect(toggle?.getAttribute("title")).toBeNull()
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"]')?.querySelector('[title]')).toBeNull()
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"]')?.textContent).toBe("")
    await act(async () => {
      click(toggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const hidePatches = fake.calls.filter(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { hidden?: boolean }).hidden === true)
    expect(hidePatches).toHaveLength(1)
    expect((hidePatches[0]?.body as { models: string[] }).models.sort()).toEqual(["deepseek-chat", "deepseek-reasoner"])
    expect(hidePatches[0]?.body).not.toHaveProperty("blocked", true)
    expect(fake.calls.find(call => call.url === "/matter/gateway/providers" && call.method === "PATCH")).toBeUndefined()
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false")
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')?.getAttribute("aria-label")).toBe("全部显示 DeepSeek 的模型")
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"]')?.textContent).toBe("")

    await act(async () => {
      click(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const showPatches = fake.calls.filter(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { hidden?: boolean }).hidden === false)
    expect(showPatches).toHaveLength(1)
    expect((showPatches[0]?.body as { models: string[] }).models.sort()).toEqual(["deepseek-chat", "deepseek-reasoner"])
    expect(showPatches[0]?.body).toMatchObject({ blocked: false })
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")
  })

  it("shows a mixed group as unchecked and shows all when clicked", async () => {
    const fake = createFakeFetch()
    await act(async () => {
      await fake.fetchImpl("/matter/gateway/models", {
        method: "PATCH",
        body: JSON.stringify({ provider: "deepseek", model: "deepseek-chat", hidden: true }),
      })
    })
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const toggle = container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')
    expect(toggle?.getAttribute("aria-checked")).toBe("false")
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"]')?.textContent).toBe("")
    const callsBefore = fake.calls.length
    await act(async () => {
      click(toggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const showPatches = fake.calls.slice(callsBefore).filter(call => call.url === "/matter/gateway/models" && call.method === "PATCH" && (call.body as { hidden?: boolean }).hidden === false)
    expect(showPatches).toHaveLength(1)
    expect((showPatches[0]?.body as { models: string[] }).models.sort()).toEqual(["deepseek-chat", "deepseek-reasoner"])
    expect(showPatches[0]?.body).toMatchObject({ blocked: false })
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')?.getAttribute("aria-checked")).toBe("true")
  })

  it("collapses and expands a model group from its header", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    expect(container.querySelectorAll("[data-gateway-model]")).toHaveLength(3)
    const collapse = container.querySelector('[data-gateway-group-collapse="deepseek"]') as HTMLButtonElement
    expect(collapse.getAttribute("aria-expanded")).toBe("true")
    await act(async () => { click(collapse) })
    expect(container.querySelector('[data-gateway-model-group="deepseek"]')?.getAttribute("data-gateway-group-collapsed")).toBe("true")
    expect(container.querySelectorAll('[data-gateway-model-group="deepseek"] [data-gateway-model]')).toHaveLength(0)
    expect(container.querySelector('[data-gateway-group-collapse="deepseek"]')?.getAttribute("aria-expanded")).toBe("false")
    // The group switch stays reachable while collapsed.
    expect(container.querySelector('[data-gateway-group-toggle="deepseek"] [role="switch"]')).not.toBeNull()
    await act(async () => { click(container.querySelector('[data-gateway-group-collapse="deepseek"]')) })
    expect(container.querySelectorAll('[data-gateway-model-group="deepseek"] [data-gateway-model]')).toHaveLength(2)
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
      // The issued key uses the shared Modal primitive, which portals to document.body.
      const dialog = document.body.querySelector("[data-gateway-issued-key]")
      expect(dialog).not.toBeNull()
      expect(dialog?.textContent).toContain("明文密钥只显示一次")
      const secretInput = dialog?.querySelector("input")
      expect((secretInput as HTMLInputElement).value).toBe("vk-test-plaintext-key")
      expect(document.body.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true")
      expect(container.textContent).toContain("GK-2")
      expect(document.body.innerHTML).not.toContain("localStorage")
      expect(storageWrites).toEqual([])

      const closeButton = [...document.body.querySelectorAll('[role="dialog"] button')].find(button => button.textContent?.includes("我已保存，关闭"))
      await act(async () => {
        click(closeButton ?? null)
      })
      expect(document.body.querySelector("[data-gateway-issued-key]")).toBeNull()
      expect(document.body.innerHTML).not.toContain("vk-test-plaintext-key")

      // Revocation asks for an explicit acknowledgement first.
      await act(async () => {
        click(container.querySelector('[data-gateway-revoke="GK-2"]'))
      })
      const confirm = document.body.querySelector('[role="dialog"]')
      expect(confirm?.textContent).toContain("吊销虚拟 Key GK-2")
      const confirmButton = [...(confirm?.querySelectorAll("button") ?? [])].find(button => button.textContent?.includes("确认吊销"))
      expect((confirmButton as HTMLButtonElement | undefined)?.disabled).toBe(true)
      expect(fake.calls.find(call => call.url === "/matter/gateway/keys/GK-2" && call.method === "DELETE")).toBeUndefined()

      await act(async () => {
        click(confirm?.querySelector('input[type="checkbox"]') ?? null)
      })
      expect((confirmButton as HTMLButtonElement | undefined)?.disabled).toBe(false)
      await act(async () => {
        click(confirmButton ?? null)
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

  it("uses segmented tabs with arrow-key navigation and aria-controls wiring", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const tablist = container.querySelector('[role="tablist"]')
    expect(tablist?.getAttribute("aria-label")).toBe("模型网关导航")
    const tabs = [...container.querySelectorAll('[role="tab"]')] as HTMLElement[]
    expect(tabs).toHaveLength(4)
    const panel = container.querySelector('[role="tabpanel"]')
    expect(panel).not.toBeNull()
    for (const tab of tabs) expect(tab.getAttribute("aria-controls")).toBe(panel?.id)
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true")
    expect(tabs[0]?.getAttribute("tabindex")).toBe("0")
    expect(tabs[1]?.getAttribute("tabindex")).toBe("-1")
    expect(panel?.getAttribute("aria-labelledby")).toBe(tabs[0]?.id)

    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))
    })
    await flush()
    const nextTabs = [...container.querySelectorAll('[role="tab"]')] as HTMLElement[]
    expect(nextTabs[1]?.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(nextTabs[1])
    expect(nextTabs[1]?.getAttribute("tabindex")).toBe("0")
    expect(nextTabs[0]?.getAttribute("tabindex")).toBe("-1")
    // The panel now describes the selected tab.
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(nextTabs[1]?.id)

    await act(async () => {
      nextTabs[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }))
    })
    await flush()
    const endTabs = [...container.querySelectorAll('[role="tab"]')] as HTMLElement[]
    expect(endTabs[3]?.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(endTabs[3])

    await act(async () => {
      endTabs[3]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }))
    })
    await flush()
    expect([...container.querySelectorAll('[role="tab"]')][0]?.getAttribute("aria-selected")).toBe("true")
  })

  it("moves focus into the modal, traps Tab, and restores focus on Escape", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="keys"]')) })
    await flush()
    const submit = container.querySelector("[data-gateway-issue-key]") as HTMLButtonElement
    submit.focus()
    await act(async () => {
      submit.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(dialog.textContent).toContain("新虚拟 Key 已签发")

    // Tab from the last focusable control wraps to the first instead of escaping the dialog.
    const buttons = [...dialog.querySelectorAll("button")] as HTMLButtonElement[]
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    buttons[buttons.length - 1]?.focus()
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }))
    })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(buttons[0])

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await flush()
    expect(document.body.querySelector("[data-gateway-issued-key]")).toBeNull()

    // A dialog opened from a control that stays enabled restores focus to that control.
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const opener = container.querySelector('[data-gateway-model-open="deepseek/deepseek-chat"]') as HTMLButtonElement
    await act(async () => { opener.focus() })
    await act(async () => { click(opener) })
    expect(document.body.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await flush()
    expect(document.body.querySelector('[data-gateway-model-detail="deepseek/deepseek-chat"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it("portals the switch tooltip out of the scrolling panel", async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    class StubResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver
    try {
      const fake = createFakeFetch()
      const container = await render(fake.fetchImpl)
      await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
      await flush()
      const anchor = container.querySelector('[data-gateway-toggle-hidden="deepseek/deepseek-chat"]')?.parentElement as HTMLElement
      expect(anchor.getAttribute("title")).toBeNull()
      await act(async () => { anchor.dispatchEvent(new FocusEvent("focusin", { bubbles: true })) })
      await flush()
      const tooltip = document.body.querySelector('[role="tooltip"]')
      expect(tooltip).not.toBeNull()
      expect(tooltip?.getAttribute("data-portal")).toBe("true")
      expect(container.contains(tooltip)).toBe(false)
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })

  it("shows a busy skeleton and an in-place retry after the first load fails", async () => {
    const pendingFetch: typeof fetch = () => new Promise<Response>(() => {})
    const container = await render(pendingFetch)
    const skeleton = container.querySelector("[data-gateway-loading]")
    expect(skeleton?.getAttribute("role")).toBe("status")
    expect(skeleton?.getAttribute("aria-busy")).toBe("true")
    expect(skeleton?.textContent).toContain("正在读取模型网关…")
    expect(container.querySelector('[role="tabpanel"]')).toBeNull()

    const fake = createFakeFetch()
    let failures = 1
    const recoveredFetch: typeof fetch = async (input, init) => {
      if (failures > 0) {
        failures -= 1
        return new Response(JSON.stringify({ error: { code: "unavailable", message: "gateway booting" } }), { status: 503, headers: { "content-type": "application/json" } })
      }
      return fake.fetchImpl(input, init)
    }
    const failed = await render(recoveredFetch)
    expect(failed.querySelector("[data-gateway-loading]")).toBeNull()
    expect(failed.querySelector('[role="tabpanel"]')).toBeNull()
    const alert = failed.querySelector("[data-gateway-error]")
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain("gateway booting")
    const retry = failed.querySelector("[data-gateway-retry]") as HTMLButtonElement
    expect(retry.textContent).toBe("重试")
    await act(async () => { click(retry) })
    await flush()
    expect(failed.querySelector("[data-gateway-error]")).toBeNull()
    expect(failed.querySelectorAll("[data-gateway-provider]")).toHaveLength(2)
  })

  it("names the provider switch after its setting and reports success through a toast", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const toggle = container.querySelector('[data-gateway-provider-toggle="deepseek"]')
    expect(toggle?.getAttribute("role")).toBe("switch")
    expect(toggle?.getAttribute("aria-label")).toBe("DeepSeek 供应商启用")
    expect(toggle?.getAttribute("aria-checked")).toBe("true")
    expect(toggle?.textContent).toBe("已启用")

    await act(async () => {
      click(toggle)
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const toast = document.body.querySelector('[role="alert"]')
    expect(toast?.textContent).toContain("供应商开关已更新")
    expect(container.textContent).not.toContain("供应商开关已更新")
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  it("shows the enabled state once in the card header switch and omits the ready credential badge", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    const toggle = card.querySelector('[data-gateway-provider-toggle="deepseek"]') as HTMLElement
    expect(toggle.getAttribute("role")).toBe("switch")
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(toggle.getAttribute("aria-label")).toBe("DeepSeek 供应商启用")
    expect(toggle.textContent).toBe("已启用")
    expect(card.textContent?.match(/已启用/g) ?? []).toHaveLength(1)
    expect(card.textContent).not.toContain("凭据就绪")
  })

  it("keeps the credential-missing warning badge on provider cards", async () => {
    const fake = createFakeFetch()
    const volcengine = fake.state.providers[1] as { credential: string }
    volcengine.credential = "missing"
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="volcengine"]') as HTMLElement
    expect(card.textContent).toContain("凭据缺失")
    expect(card.textContent).not.toContain("凭据就绪")
  })

  it("shows the model summary in the compact in-row hover panel", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const hover = container.querySelector('[data-gateway-model-hover="deepseek/deepseek-chat"]')
    expect(hover).not.toBeNull()
    expect(hover?.textContent).toContain("提供商")
    expect(hover?.textContent).toContain("上下文")
    expect(hover?.textContent).toContain("128,000")
    expect(hover?.textContent).toContain("DeepSeek Chat")
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
  })

  it("shows a per-credit book as a multiplier in the model hint panel", async () => {
    const fake = createFakeFetch()
    fake.state.providers.push({ provider: "workbuddy-agent", displayName: "WorkBuddy", kind: "agent", enabled: true, modelCount: 1, availableCount: 1, credential: "ready", credentialSource: "credentials.json", stale: false, baseURL: null, apiKeyEnv: [] })
    fake.state.models.push({
      id: "workbuddy-agent/deepseek-v4-pro", provider: "workbuddy-agent", model: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", displayName: "DeepSeek-V4-Pro",
      hidden: false, blocked: false, served: true, selectable: true, providerEnabled: true, inCatalog: true, contextWindow: 300000,
      reasoning_efforts: { low: "low", high: "high", max: "max" },
      commercial: { price: { currency: "credit", unit: "per_credit", input: 0.51, output: 0.51, source: "price-book" } },
    })
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="models"]')) })
    await flush()
    const hover = container.querySelector('[data-gateway-model-hover="workbuddy-agent/deepseek-v4-pro"]')
    expect(hover).not.toBeNull()
    expect(hover?.textContent).toContain("积分倍率")
    expect(hover?.textContent).toContain("×0.51")
    expect(hover?.textContent).toContain("思考档位")
    expect(hover?.textContent).toContain("low / high / max")
    expect(hover?.textContent).not.toContain("/ 1M")
  })

  it("labels the blank virtual-key actions column distinctly from status", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="keys"]')) })
    await flush()
    const headers = [...container.querySelectorAll("thead th")]
    const names = headers.map(th => th.getAttribute("aria-label") ?? th.textContent ?? "")
    expect(names).toContain("状态")
    expect(names.filter(name => name === "状态")).toHaveLength(1)
    expect(headers.at(-1)?.getAttribute("aria-label")).toBe("操作")
    expect(headers.at(-1)?.textContent).toBe("")
  })

  it("renders a provider balance progress bar only when a usable total is reported", async () => {
    const withoutTotal = createFakeFetch()
    const container = await render(withoutTotal.fetchImpl)
    const deepseekCard = container.querySelector('[data-gateway-provider="deepseek"]')
    const deepseekBalance = deepseekCard?.querySelector('[data-gateway-provider-balance="deepseek"]')
    expect(deepseekBalance).not.toBeNull()
    expect(deepseekBalance?.querySelector('[role="progressbar"]')).toBeNull()
    expect(deepseekBalance?.textContent).toContain("CNY 47.82")
    expect(deepseekBalance?.textContent).not.toContain("该供应商不提供总额")

    const volcengineBalance = container.querySelector('[data-gateway-provider="volcengine"] [data-gateway-provider-balance="volcengine"]')
    expect(volcengineBalance?.textContent).toContain("暂无余额数据")
    expect(volcengineBalance?.textContent).toContain("该供应商暂不支持余额读取")
    expect(volcengineBalance?.querySelector('[role="progressbar"]')).toBeNull()
    expect(volcengineBalance?.textContent).not.toContain("CNY 0")

    const withTotal = createFakeFetch({
      balance: {
        checkedAt: "2026-12-24T00:22:45.753Z",
        providers: [
          {
            provider: "deepseek",
            displayName: "DeepSeek",
            available: true,
            currency: "CNY",
            remaining: 75,
            total: 100,
            used: 25,
            resetsAt: "2026-12-25T00:00:00.000Z",
            windows: [{
              id: "CNY",
              label: "Balance CNY",
              unit: "money",
              currency: "CNY",
              remaining: 75,
              total: 100,
              used: 25,
              resetsAt: "2026-12-25T00:00:00.000Z",
            }],
          },
          { provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter", error: "no balance adapter", windows: [] },
        ],
      },
    })
    const withBar = await render(withTotal.fetchImpl)
    const withBalance = withBar.querySelector('[data-gateway-provider="deepseek"] [data-gateway-provider-balance="deepseek"]') as HTMLElement
    const bar = withBalance.querySelector('[data-gateway-provider-balance-window-bar="CNY"]')
    expect(bar).not.toBeNull()
    expect(bar?.getAttribute("role")).toBe("progressbar")
    expect(bar?.getAttribute("aria-valuemin")).toBe("0")
    expect(bar?.getAttribute("aria-valuemax")).toBe("100")
    expect(bar?.getAttribute("aria-valuenow")).toBe("25")
    expect(bar?.getAttribute("aria-label")).toBe("Balance CNY 额度使用")
    expect(withBalance.querySelector('[data-gateway-provider-balance-bar]')).toBeNull()
    const balanceText = withBalance.textContent
    expect(balanceText).toContain("已用 CNY 25 / 总额 CNY 100")
    expect(balanceText).toContain("重置：2026-12-25 00:00:00")
    expect(balanceText?.match(/重置/g) ?? []).toHaveLength(1)
    expect(balanceText).not.toContain("该供应商不提供总额")
  })

  it("falls back to the provider summary when an available provider reports no windows", async () => {
    const fake = createFakeFetch({
      balance: {
        checkedAt: "2026-12-24T00:22:45.753Z",
        providers: [
          { provider: "deepseek", displayName: "DeepSeek", available: true, currency: "CNY", remaining: 42, total: 100, used: 58, resetsAt: "2026-12-26T00:00:00.000Z", windows: [] },
        ],
      },
    })
    const container = await render(fake.fetchImpl)
    const balance = container.querySelector('[data-gateway-provider="deepseek"] [data-gateway-provider-balance="deepseek"]') as HTMLElement
    expect(balance.querySelector('[data-gateway-provider-balance-window]')).toBeNull()
    const bar = balance.querySelector('[data-gateway-provider-balance-bar="deepseek"]')
    expect(bar?.getAttribute("role")).toBe("progressbar")
    expect(bar?.getAttribute("aria-valuenow")).toBe("58")
    expect(balance.textContent).toContain("已用 CNY 58 / 总额 CNY 100")
    expect(balance.textContent).toContain("剩余 CNY 42")
    expect(balance.textContent).toContain("重置：2026-12-26 00:00:00")
  })

  it("keeps provider card content when balance data is missing", async () => {
    const fake = createFakeFetch({
      balance: {
        checkedAt: "2026-12-24T00:22:45.753Z",
        providers: [
          { provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter", windows: [] },
        ],
      },
    })
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="deepseek"]')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain("DeepSeek")
    expect(card?.textContent).not.toContain("凭据就绪")
    expect(card?.querySelector('[data-gateway-provider-toggle="deepseek"]')).not.toBeNull()
    expect(card?.querySelector('[data-gateway-provider-toggle="deepseek"]')?.textContent).toBe("已启用")
    expect(card?.querySelector('[data-gateway-provider-balance="deepseek"]')?.textContent).toContain("余额信息暂不可用")
    expect(card?.querySelector('[data-gateway-provider-balance="deepseek"] [role="progressbar"]')).toBeNull()
  })

  it("keeps provider technical details in the detail dialog instead of the card", async () => {
    const fake = createFakeFetch()
    const deepseek = fake.state.providers[0] as Record<string, unknown>
    deepseek.credentialReason = "env override"
    deepseek.lastSyncedAt = "2026-12-24T00:20:00.000Z"
    deepseek.lastError = "upstream timeout"
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    expect(card.textContent).toContain("DeepSeek")
    expect(card.textContent).toContain("deepseek")
    expect(card.textContent).not.toContain("上游地址")
    expect(card.textContent).not.toContain("凭据变量名")
    expect(card.textContent).not.toContain("最近同步")
    expect(card.textContent).not.toContain("最近错误")
    expect(card.textContent).not.toContain("https://api.deepseek.com/v1")
    expect(card.textContent).not.toContain("DEEPSEEK_API_KEY")

    await act(async () => { click(card) })
    const detail = document.body.querySelector('[data-gateway-provider-detail="deepseek"]') as HTMLElement
    expect(detail).not.toBeNull()
    expect(detail.textContent).toContain("deepseek")
    expect(detail.querySelector('[data-gateway-provider-detail-status="deepseek"]')?.textContent).toBe("已启用")
    expect(kvField(detail, "ID")).toBeUndefined()
    expect(kvField(detail, "计费类型")).toBe("API 按量")
    expect(kvField(detail, "凭据")).toBe("凭据就绪 · env · env override")
    expect(kvField(detail, "来源")).toBeUndefined()
    expect(kvField(detail, "原因")).toBeUndefined()
    expect(kvField(detail, "类型")).toBe("openai")
    expect(kvField(detail, "上游地址")).toBe("https://api.deepseek.com/v1")
    expect(kvField(detail, "凭据变量名")).toBe("DEEPSEEK_API_KEY")
    expect(kvField(detail, "最近同步")).toBeDefined()
    expect(kvField(detail, "最近错误")).toBe("upstream timeout")
  })

  it("opens provider details from a card, exposes grouped content, closes with Escape and restores focus", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    expect(card.getAttribute("role")).toBe("button")
    expect(card.getAttribute("tabindex")).toBe("0")
    expect(card.getAttribute("aria-label")).toBe("查看 DeepSeek 详情")

    await act(async () => { click(card) })
    const detail = document.body.querySelector('[data-gateway-provider-detail="deepseek"]') as HTMLElement
    expect(detail).not.toBeNull()
    const dialog = detail.closest('[role="dialog"]') as HTMLElement
    expect(dialog.getAttribute("aria-modal")).toBe("true")
    expect(dialog.getAttribute("aria-label")).toBe("DeepSeek（deepseek）")
    expect(dialog.getAttribute("aria-labelledby")).toBeNull()
    expect(detail.querySelectorAll("h2, h3")).toHaveLength(1)
    expect(detail.querySelectorAll('[data-gateway-provider-detail-close="deepseek"]')).toHaveLength(1)
    expect([...dialog.querySelectorAll("button")].filter(button => button.textContent?.trim() === "关闭")).toHaveLength(1)
    expect(detail.querySelector('[data-gateway-provider-detail-status="deepseek"]')?.textContent).toBe("已启用")
    expect(kvField(detail, "启用状态")).toBeUndefined()
    expect(kvField(detail, "ID")).toBeUndefined()
    expect(kvField(detail, "计费类型")).toBe("API 按量")
    expect(kvField(detail, "凭据")).toBe("凭据就绪 · env")
    expect(kvField(detail, "类型")).toBe("openai")
    expect(kvField(detail, "上游地址")).toBe("https://api.deepseek.com/v1")
    expect(kvField(detail, "凭据变量名")).toBe("DEEPSEEK_API_KEY")
    expect(detail.querySelector('[data-gateway-provider-detail-toggle="deepseek"]')).not.toBeNull()
    expect(detail.querySelector('[data-gateway-provider-detail-close="deepseek"]')).not.toBeNull()

    // The former balance/catalog tabs are merged into the single detail view.
    expect(detail.querySelector("[data-gateway-provider-detail-tab]")).toBeNull()
    expect(kvField(detail, "可用模型")).toBe("2/2 可用")
    expect(detail.querySelector('[data-gateway-provider-detail-refresh="deepseek"]')).not.toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await flush()
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).toBeNull()
    expect(document.activeElement).toBe(card)

    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).not.toBeNull()
    await act(async () => {
      click(document.body.querySelector('[data-gateway-provider-detail-close="deepseek"]'))
    })
    await flush()
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).toBeNull()
    expect(document.activeElement).toBe(card)
  })

  it("shows plan fee and subscription dates as key-value rows in the provider detail", async () => {
    const fake = createFakeFetch({
      balance: {
        checkedAt: "2026-12-24T00:22:45.753Z",
        providers: [{
          provider: "deepseek",
          displayName: "DeepSeek",
          billingMode: "plan",
          plan: {
            name: "GOAT",
            amount: 10,
            currency: "USD",
            interval: "monthly",
            status: "active",
            subscribedAt: "2026-08-18T04:03:36.000Z",
            renewsAt: "2027-01-18T04:03:36.000Z",
          },
          available: true,
          windows: [],
        }],
      },
    })
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-provider="deepseek"]')) })
    const detail = document.body.querySelector('[data-gateway-provider-detail="deepseek"]') as HTMLElement
    expect(kvField(detail, "计费类型")).toBe("套餐")
    expect(kvField(detail, "套餐")).toBe("GOAT")
    expect(kvField(detail, "套餐金额")).toBe("USD 10 / 月")
    expect(kvField(detail, "订阅日期")).toBe("2026-08-18 04:03:36")
    expect(kvField(detail, "下次续订")).toBe("2027-01-18 04:03:36")
    expect(kvField(detail, "订阅状态")).toBe("生效中")
  })

  it("does not open provider details when clicking the card status switch and keeps catalog refresh inside the detail dialog", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    expect(container.querySelector("[data-gateway-provider-refresh]")).toBeNull()
    await act(async () => {
      click(container.querySelector('[data-gateway-provider-toggle="deepseek"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).toBeNull()
    await act(async () => { click(container.querySelector('[data-gateway-provider-filter-group="disabled"]')) })
    const disabledCard = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    await act(async () => { click(disabledCard.querySelector('[data-gateway-provider-toggle="deepseek"]')) })
    await flush()
    await act(async () => { click(container.querySelector('[data-gateway-provider-filter-group="enabled"]')) })
    await act(async () => { click(container.querySelector('[data-gateway-provider="deepseek"]')) })
    const detail = document.body.querySelector('[data-gateway-provider-detail="deepseek"]') as HTMLElement
    await act(async () => {
      click(detail.querySelector('[data-gateway-provider-detail-refresh="deepseek"]'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(fake.calls.find(call => call.url === "/matter/gateway/catalog/refresh" && (call.body as { provider?: string }).provider === "deepseek")).toBeDefined()
  })

  it("renders quota windows as progress bars, skips the summary duplicate and hides epoch resets", async () => {
    const fake = createFakeFetch({
      balance: {
        checkedAt: "2026-12-24T00:22:45.753Z",
        providers: [
          {
            provider: "deepseek",
            displayName: "DeepSeek",
            available: true,
            remaining: 34.99,
            total: 70,
            used: 35.01,
            resetsAt: "1970-01-01T00:00:00.000Z",
            windows: [
              { id: "month", label: "Month", unit: "credit", remaining: 34.99, total: 70, resetsAt: "1970-01-01T00:00:00.000Z" },
              { id: "5h", label: "5h", unit: "credit", remaining: 7, total: 14, used: 7, resetsAt: "2026-12-25T00:00:00.000Z" },
              { id: "week", label: "week", unit: "credit", remaining: 35, total: 35, used: 0, resetsAt: 0 },
              { id: "bonus", label: "Bonus", unit: "credit", remaining: 5 },
            ],
          },
          { provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter", windows: [] },
        ],
      },
    })
    const container = await render(fake.fetchImpl)
    const card = container.querySelector('[data-gateway-provider="deepseek"]') as HTMLElement
    const cardBalance = card.querySelector('[data-gateway-provider-balance="deepseek"]') as HTMLElement
    expect(cardBalance).not.toBeNull()
    expect(cardBalance.querySelectorAll("[data-gateway-provider-balance-window]")).toHaveLength(4)
    expect([...cardBalance.querySelectorAll('[role="progressbar"]')].map(bar => bar.getAttribute("aria-valuenow")))
      .toEqual(["50.01", "50", "0"])
    expect(cardBalance.textContent).toContain("Month")
    expect(cardBalance.textContent).toContain("5h")
    expect(cardBalance.textContent).toContain("week")
    expect(cardBalance.textContent).toContain("Bonus")
    expect(cardBalance.textContent).toContain("重置：2026-12-25 00:00:00")
    expect(cardBalance.textContent).not.toContain("1970-01-01")
    expect(cardBalance.textContent?.match(/重置/g) ?? []).toHaveLength(1)
    expect(cardBalance.querySelector('[data-gateway-provider-balance-bar]')).toBeNull()
    const cardFiveHour = cardBalance.querySelector('[data-gateway-provider-balance-window="5h"]') as HTMLElement
    expect(cardFiveHour).not.toBeNull()
    expect(cardFiveHour.querySelector('[data-gateway-provider-balance-window-bar="5h"]')?.getAttribute("aria-valuenow")).toBe("50")
    expect(cardFiveHour.textContent).toContain("已用 7 / 总额 14")
    const cardBonus = cardBalance.querySelector('[data-gateway-provider-balance-window="bonus"]') as HTMLElement
    expect(cardBonus.querySelector('[role="progressbar"]')).toBeNull()
    expect(cardBonus.textContent).toContain("剩余 5")

  })

  it("renders OpenCode Go percentage windows with totals and progress bars", async () => {
    const fake = createFakeFetch({ balance: opencodeGoBalancePayload() })
    fake.state.providers.push({
      provider: "opencode-go",
      displayName: "OpenCode Go",
      kind: "openai",
      enabled: true,
      modelCount: 0,
      availableCount: 0,
      credential: "ready",
      stale: false,
      baseURL: null,
      apiKeyEnv: ["OPENCODE_GO_API_KEY"],
    })
    const container = await render(fake.fetchImpl)
    const cardSummary = container.querySelector('[data-gateway-provider="opencode-go"] [data-gateway-provider-balance="opencode-go"]')
    expect(cardSummary?.textContent).toContain("已用 40% / 总额 100%")
    expect(cardSummary?.textContent).toContain("已用 10% / 总额 100%")
    expect(cardSummary?.textContent).toContain("已用 0% / 总额 100%")
    expect(cardSummary?.textContent).toContain("5h")
    expect(cardSummary?.textContent).toContain("week")
    expect(cardSummary?.textContent).toContain("month")
    expect(cardSummary?.textContent).toContain("重置：2026-12-24 05:00:00")
    expect(cardSummary?.textContent).toContain("重置：2026-12-29 00:00:00")
    expect(cardSummary?.textContent?.match(/重置/g) ?? []).toHaveLength(2)
    expect(cardSummary?.textContent).not.toContain("该供应商不提供总额")
    expect(cardSummary?.querySelector('[data-gateway-provider-balance-bar]')).toBeNull()
    expect([...(cardSummary?.querySelectorAll('[role="progressbar"]') ?? [])].map(bar => bar.getAttribute("aria-valuenow")))
      .toEqual(["40", "10", "0"])
    const cardMonth = cardSummary?.querySelector('[data-gateway-provider-balance-window="month"]') as HTMLElement
    expect(cardMonth.textContent).not.toContain("重置")

  })

  it("renders MiniMax percentage windows as progress bars without duplicate reset notes or a no-total hint", async () => {
    const fake = createFakeFetch({ balance: minimaxBalancePayload() })
    fake.state.providers.push({
      provider: "minimax",
      displayName: "MiniMax",
      kind: "openai",
      enabled: true,
      modelCount: 0,
      availableCount: 0,
      credential: "ready",
      stale: false,
      baseURL: null,
      apiKeyEnv: ["MINIMAX_TOKEN_PLAN_CN_API_KEY"],
    })
    const container = await render(fake.fetchImpl)
    const cardSummary = container.querySelector('[data-gateway-provider="minimax"] [data-gateway-provider-balance="minimax"]') as HTMLElement
    expect(cardSummary).not.toBeNull()
    expect(cardSummary.textContent).toContain("已用 20% / 总额 100%")
    expect(cardSummary.textContent).toContain("已用 40% / 总额 100%")
    expect([...cardSummary.querySelectorAll('[role="progressbar"]')].map(bar => bar.getAttribute("aria-valuenow")))
      .toEqual(["20", "40"])
    expect(cardSummary.querySelector('[data-gateway-provider-balance-window-bar="5h"]')?.getAttribute("aria-valuenow")).toBe("20")
    expect(cardSummary.querySelector('[data-gateway-provider-balance-window-bar="week"]')?.getAttribute("aria-valuenow")).toBe("40")
    expect(cardSummary.textContent).toContain("重置：2026-12-25 01:00:00")
    expect(cardSummary.textContent).toContain("重置：2026-12-29 00:00:00")
    expect(cardSummary.textContent?.match(/重置/g) ?? []).toHaveLength(2)
    expect(cardSummary.textContent).not.toContain("该供应商不提供总额")

  })

  it("filters provider cards by enabled state with counts and restores the original card interactions", async () => {
    const fake = createFakeFetch()
    ;(fake.state.providers[1] as { enabled: boolean }).enabled = false
    const container = await render(fake.fetchImpl)
    const filter = container.querySelector("[data-gateway-provider-filter]") as HTMLElement
    expect(filter).not.toBeNull()
    expect(filter.getAttribute("role")).toBe("group")
    expect(filter.getAttribute("aria-label")).toBe("按启用状态筛选供应商")
    const groups = [...filter.querySelectorAll("[data-gateway-provider-filter-group]")] as HTMLElement[]
    expect(groups.map(button => button.getAttribute("data-gateway-provider-filter-group"))).toEqual(["enabled", "disabled", "all"])
    const count = (group: string): string => filter.querySelector(`[data-gateway-provider-filter-count="${group}"]`)?.textContent ?? ""
    expect(count("all")).toBe("2")
    expect(count("enabled")).toBe("1")
    expect(count("disabled")).toBe("1")
    expect(groups.map(button => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"])
    // Default view is the "已启用" tab, so the disabled provider starts hidden.
    expect([...container.querySelectorAll("[data-gateway-provider]")].map(card => card.getAttribute("data-gateway-provider"))).toEqual(["deepseek"])

    const button = (group: string): HTMLElement => filter.querySelector(`[data-gateway-provider-filter-group="${group}"]`) as HTMLElement
    await act(async () => { click(button("disabled")) })
    expect([...container.querySelectorAll("[data-gateway-provider]")].map(card => card.getAttribute("data-gateway-provider"))).toEqual(["volcengine"])
    expect(button("disabled").getAttribute("aria-pressed")).toBe("true")

    await act(async () => { click(button("all")) })
    expect(container.querySelectorAll("[data-gateway-provider]")).toHaveLength(2)
    expect(button("all").getAttribute("aria-pressed")).toBe("true")

    await act(async () => { click(button("enabled")) })
    expect([...container.querySelectorAll("[data-gateway-provider]")].map(card => card.getAttribute("data-gateway-provider"))).toEqual(["deepseek"])
    expect(button("enabled").getAttribute("aria-pressed")).toBe("true")
    expect(button("all").getAttribute("aria-pressed")).toBe("false")
    await act(async () => { click(container.querySelector('[data-gateway-provider="deepseek"]')) })
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).not.toBeNull()
    await act(async () => { click(document.body.querySelector('[data-gateway-provider-detail-close="deepseek"]')) })
    expect(document.body.querySelector('[data-gateway-provider-detail="deepseek"]')).toBeNull()
  })

  it("shows a friendly empty-state notice for a provider filter group with no providers", async () => {
    const fake = createFakeFetch()
    const container = await render(fake.fetchImpl)
    const filter = container.querySelector("[data-gateway-provider-filter]") as HTMLElement
    const disabledButton = filter.querySelector('[data-gateway-provider-filter-group="disabled"]') as HTMLElement
    expect(filter.querySelector('[data-gateway-provider-filter-count="disabled"]')?.textContent).toBe("0")
    await act(async () => { click(disabledButton) })
    expect(disabledButton.getAttribute("aria-pressed")).toBe("true")
    expect(container.querySelectorAll("[data-gateway-provider]")).toHaveLength(0)
    const empty = container.querySelector("[data-gateway-provider-filter-empty]")
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toBe("没有已停用的供应商")
  })

  it("formats the usage-tab balance card in percent units", async () => {
    const fake = createFakeFetch({ balance: opencodeGoBalancePayload() })
    const container = await render(fake.fetchImpl)
    await act(async () => { click(container.querySelector('[data-gateway-tab="usage"]')) })
    await flush()
    const card = container.querySelector('[data-gateway-balance="opencode-go"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card.textContent).toContain("剩余60%")
    expect(card.textContent).toContain("总额100%")
    expect(card.textContent).toContain("已用40%")
    expect(card.textContent).not.toContain("CNY")
  })
})
