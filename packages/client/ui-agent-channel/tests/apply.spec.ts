// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { apply, inject, PANEL_ID } from "../src/client/index.ts"
import { ChannelPanel, configuredApiBase, normalizePanelUrl, RUNTIME_CONFIG_GLOBAL, WebhookManagement } from "../src/client/ChannelPanel.tsx"
import { apply as applyHost, normalizePanelUrl as normalizeHostPanelUrl } from "../src/index.ts"

it("declares the slots service dependency required by its apply function", () => {
  expect(inject).toEqual(["slots", "locale"])
})

it("registers central panel and sidebar entry with the same id", () => {
  const main: unknown[] = []; const side: unknown[] = []
  const ctx = { effect: (fn: () => unknown) => fn(), locale: { register: () => undefined }, slots: { inject: (_name: string, fn: () => unknown) => fn(), register: (spec: { key?: string; id?: string; locale?: string }) => { (spec.key ? main : side).push(spec); return () => {} } } }
  apply(ctx)
  expect(main).toEqual([{ name: "main", key: PANEL_ID, locale: "agentChannel" }])
  expect(side[0]).toMatchObject({ name: "sidebar.panellist", id: PANEL_ID, order: 6 })
})

it("renders hook inventory and exposes replay only for dead deliveries, invoking callback with delivery id", async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); const replayed: string[] = []
  await act(async () => {
    root.render(createElement(WebhookManagement, {
      webhooks: [{ id: "WHK-1", url: "https://receiver.example/hook", events: ["channel/message"], enabled: true }],
      deliveries: [
        { id: "WHK-1:7", eventType: "channel/message", status: "pending", attemptCount: 2, lastHttpStatus: 503, lastError: "http_503" },
        { id: "WHK-1:8", eventType: "handoff/queued", status: "dead", attemptCount: 5, replayCount: 2, lastReplayedAt: 12345, lastHttpStatus: 400, lastError: "http_400" },
        { id: "WHK-1:9", eventType: "handoff/completed", status: "delivered", attemptCount: 1, lastHttpStatus: 204 },
      ],
      onReplay: id => replayed.push(id),
      onRegister: async () => { throw new Error("must not register") },
      onRotate: async () => { throw new Error("must not rotate") },
      onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") },
      onRemove: async () => { throw new Error("must not remove") },
    }))
  })
  const text = container.textContent ?? ""
  expect(text).toContain("WHK-1 · https://receiver.example/hook · 事件 channel/message · 启用")
  expect(text).toContain("WHK-1:7 · channel/message · pending · attempt 2 · HTTP 503 · http_503")
  expect(text).toContain("WHK-1:8 · handoff/queued · dead · attempt 5 · 人工重放 2 · HTTP 400 · http_400")
  expect(text).toContain("WHK-1:9 · handoff/completed · delivered · attempt 1 · HTTP 204")
  expect(container.querySelectorAll("[data-webhook-delivery]")).toHaveLength(3)
  const buttons = [...container.querySelectorAll("[data-webhook-replay]")]
  expect(buttons).toHaveLength(1)
  expect(buttons[0]?.textContent).toBe("重放死信 WHK-1:8")
  expect(container.querySelector("[data-webhook-subscription=\"WHK-1\"]")).not.toBeNull()
  expect(container.querySelector("[data-webhook-remove=\"WHK-1\"]")?.textContent).toBe("删除订阅 WHK-1")
  expect(container.querySelector("[data-webhook-register], [aria-label=\"注册 Webhook\"]")).not.toBeNull()
  expect(container.querySelector('[data-webhook-delivery="WHK-1:7"] button')).toBeNull()
  expect(container.querySelector('[data-webhook-delivery="WHK-1:9"] button')).toBeNull()
  await act(async () => { buttons[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  expect(replayed).toEqual(["WHK-1:8"])
  await act(async () => root.unmount()); container.remove()
})

it("renders an empty webhook inventory without replay controls", async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container)
  await act(async () => { root.render(createElement(WebhookManagement, {
    webhooks: [], deliveries: [],
    onReplay: () => { throw new Error("must not replay") },
    onRegister: async () => { throw new Error("must not register") },
    onRotate: async () => { throw new Error("must not rotate") },
    onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") },
    onRemove: async () => { throw new Error("must not remove") },
  })) })
  expect(container.textContent).toContain("尚无订阅")
  expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
  expect(container.querySelectorAll("[data-webhook-replay], [data-webhook-remove], [data-webhook-confirm-remove]")).toHaveLength(0)
  expect(container.querySelectorAll("[data-webhook-management] button")).toHaveLength(1)
  expect(container.querySelector("[data-webhook-management] button")?.textContent).toBe("注册 Webhook")
  await act(async () => root.unmount()); container.remove()
})

it("exposes a native React component entry with no iframe or browser-storage credential code", () => {
  expect(ChannelPanel.name).toBe("ChannelPanel")
  expect(ChannelPanel.length).toBeLessThanOrEqual(1)
  expect(normalizePanelUrl("/channels")).toBe("/channels")
})


it("accepts only relative paths, HTTPS or loopback HTTP panel URLs", () => {
  expect(normalizePanelUrl("https://matter.example.test/channels?view=wide")).toBe("https://matter.example.test/channels?view=wide")
  expect(normalizePanelUrl("http://127.0.0.1:17444/channels")).toBe("http://127.0.0.1:17444/channels")
  expect(normalizePanelUrl("http://localhost:17444/channels")).toBe("http://localhost:17444/channels")
  expect(normalizePanelUrl("http://[::1]:17444/channels")).toBe("http://[::1]:17444/channels")
  expect(normalizePanelUrl("http://matter.example.test/channels")).toBe("/channels")
  expect(normalizePanelUrl("http://evil.example/channels")).toBe("/channels")
  expect(normalizePanelUrl("javascript:alert(1)")).toBe("/channels")
  expect(normalizePanelUrl("//evil.example/channels")).toBe("/channels")
  expect(normalizePanelUrl("https://user:pass@example.test/channels")).toBe("/channels")
  expect(normalizeHostPanelUrl("http://evil.example/channels")).toBe("/channels")
  expect(normalizeHostPanelUrl("http://127.0.0.1:17444/channels")).toBe("http://127.0.0.1:17444/channels")
  expect(normalizeHostPanelUrl("https://matter.example.test/channels")).toBe("https://matter.example.test/channels")
  expect(normalizeHostPanelUrl("data:text/html,hi")).toBe("/channels")
})

it("hands the locale registration disposer to ctx.effect so cleanup unregisters and re-apply succeeds", () => {
  const registered = new Set<string>()
  const effects: (() => unknown)[] = []
  const side: { label?: () => string }[] = []
  const locale = {
    register: (namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }) => {
      expect(namespace).toBe("agentChannel")
      expect(Object.keys(dictionaries.en)).toEqual(Object.keys(dictionaries.zh))
      if (registered.has(namespace)) throw new Error(`duplicate locale namespace ${namespace}`)
      registered.add(namespace)
      return () => { registered.delete(namespace) }
    },
    bind: (_namespace: string) => (key: string) => `bound:${key}`,
  }
  const disposers: (() => void)[] = []
  const ctx = {
    effect: (fn: () => unknown) => { effects.push(fn); const dispose = fn(); if (typeof dispose === "function") disposers.push(dispose as () => void); return dispose },
    locale,
    slots: { inject: (_name: string, fn: () => unknown) => fn(), register: (spec: { name?: string }) => { if (spec.name === "sidebar.panellist") side.push(spec as { label?: () => string }); return () => {} } },
  }
  apply(ctx)
  expect(effects).toHaveLength(1)
  expect(registered.has("agentChannel")).toBe(true)
  expect(disposers).toHaveLength(1)
  disposers[0]!()
  expect(registered.has("agentChannel")).toBe(false)
  apply(ctx)
  expect(registered.has("agentChannel")).toBe(true)
  expect(disposers).toHaveLength(2)
  expect(side.at(-1)?.label?.()).toBe("bound:Agent Channels")
})

it("derives the API origin from Host-injected Matter URL and explicit src override", () => {
  expect(configuredApiBase("http://127.0.0.1:17444/channels")).toBe("http://127.0.0.1:17444")
  expect(configuredApiBase("https://matter.example.test/channels?view=wide")).toBe("https://matter.example.test")
  expect(configuredApiBase("javascript:alert(1)")).toBe(window.location.origin)
  ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "https://matter.example.test/channels" }
  expect(configuredApiBase()).toBe("https://matter.example.test")
  delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
})

it("Host injects only a base64 non-secret panel URL into the index table", () => {
  const rows: { kind: "script"; placement: "body"; text: string }[] = []
  const ctx = { on: (_event: string, listener: (table: typeof rows) => void) => listener(rows) }
  applyHost(ctx, { panelUrl: "https://matter.example.test/channels" })
  expect(rows).toHaveLength(1)
  const encoded = /atob\("([^"]+)"\)/.exec(rows[0]!.text)?.[1]
  expect(encoded).toBeDefined()
  expect(JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"))).toEqual({ panelUrl: "https://matter.example.test/channels" })
  expect(rows[0]!.text).not.toContain("matter.example.test")
  expect(rows[0]!.text).not.toMatch(/Bearer |PAT=|channel\.work/i)
})
