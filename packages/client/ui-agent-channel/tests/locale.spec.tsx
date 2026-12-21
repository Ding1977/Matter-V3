// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebhookManagement } from "../src/client/WebhookManagement.tsx"
import { ChannelPanel, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"
import { en, zh, type ChannelCopyKey, type UiTranslate } from "../src/client/ui-copy.ts"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const english: UiTranslate = (key: ChannelCopyKey, vars) => {
  const raw = en[key]
  return vars === undefined ? raw : raw.replace(/\{(\w+)\}/g, (match, name: string) => name in vars ? String(vars[name]) : match)
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

describe("signed-in locale catalog", () => {
  it("keeps zh and en key sets identical with genuine English copy rather than a Chinese alias", () => {
    expect(Object.keys(en)).toEqual(Object.keys(zh))
    for (const key of Object.keys(zh) as ChannelCopyKey[]) {
      expect(typeof en[key]).toBe("string")
      expect(en[key].trim()).not.toBe("")
    }
    expect(en).not.toBe(zh)
    for (const key of ["发送", "消息", "频道", "Webhook 管理", "认证方式", "取消", "运行中", "已过期", "未知", "尚无订阅"] as const) {
      expect(en[key]).not.toBe(zh[key])
    }
    const translated = (Object.keys(zh) as ChannelCopyKey[]).filter(key => en[key] !== zh[key])
    expect(translated.length).toBeGreaterThan(Object.keys(zh).length * 0.85)
    expect(english("已加载 {count} 个频道，实时更新已连接", { count: 2 })).toBe("Loaded 2 channels; live updates connected")
    expect(english("已登录 {userId}（{role}），正在加载频道", { userId: "USR-1", role: "owner" })).toBe("Signed in as USR-1 (owner); loading channels")
  })
})

describe("injected translators drive rendered copy", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement("div"); document.body.append(container); root = createRoot(container)
    mocks.run.mockReset()
    mocks.run.mockImplementation((options: { signal: AbortSignal; onState?: (state: string, failures: number) => void }) => {
      options.onState?.("live", 0)
      return new Promise<void>(resolve => { if (options.signal.aborted) resolve(); else options.signal.addEventListener("abort", () => resolve(), { once: true }) })
    })
  })
  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove(); delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]; vi.restoreAllMocks()
  })

  it("WebhookManagement uses the injected t instead of the built-in Chinese copy", async () => {
    const t: UiTranslate = key => `T[${key}]`
    await act(async () => {
      root.render(createElement(WebhookManagement, {
        t, webhooks: [], deliveries: [],
        onReplay: () => {}, onRegister: async () => { throw new Error("unused") }, onRotate: async () => { throw new Error("unused") },
        onUpdate: async () => { throw new Error("unused") }, onSetEnabled: async () => { throw new Error("unused") }, onRemove: async () => false,
      }))
    })
    expect(container.querySelector("[data-webhook-management] h3")?.textContent).toBe("T[Webhook 管理]")
    expect(container.querySelector("form[aria-label]")?.getAttribute("aria-label")).toBe("T[注册 Webhook]")
    expect(container.querySelector("button[type=submit]")?.textContent).toBe("T[注册 Webhook]")
    expect(container.querySelector("[data-webhook-management] > p")?.textContent).toBe("T[尚无订阅]")
  })

  it("ChannelPanel renders English through the injected t and registered en dictionary", async () => {
    ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request) => {
      const url = new URL(String(inputArg))
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "English Channel" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "English Channel", policyJson: "{}" }, participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [],
        usage: [], webhooks: [], webhookDeliveries: [], approvals: [], cursor: { lastReadSeq: 0, lastAckedSeq: 0 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel as any, { t: english })) })
    expect(container.querySelector("h2")?.textContent).toBe("Agent Channels")
    expect(container.querySelector("[role=group]")?.getAttribute("aria-label")).toBe("Authentication method")
    expect(container.textContent).toContain("PAT (memory only)")
    expect(container.textContent).not.toContain("PAT（暂存）")
    const pat = container.querySelector('input[aria-label="Matter PAT"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(pat, "memory-pat")
      pat.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const connect = [...container.querySelectorAll("button")].find(item => item.textContent === "Connect")
    expect(connect).toBeTruthy()
    await act(async () => { connect!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    const start = Date.now()
    while (!container.textContent?.includes("CHN-1 · English Channel") && Date.now() - start < 1500) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    expect(container.textContent).toContain("Loaded 1 channels; live updates connected")
    expect(container.textContent).toContain("Select a channel")
    await act(async () => { ([...container.querySelectorAll("button")].find(item => item.textContent === "CHN-1 · English Channel") as HTMLButtonElement).dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    const deadline = Date.now() + 1500
    while (!container.querySelector("[data-webhook-management]") && Date.now() < deadline) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    expect(container.textContent).toContain("Opened CHN-1")
    expect(container.textContent).toContain("Webhook management")
    expect(container.textContent).toContain("No subscriptions yet")
    expect(container.textContent).toContain("Update channel policy")
    expect(container.textContent).toContain("Manual Handoff control")
    expect(container.textContent).not.toContain("Webhook 管理")
    expect(container.textContent).not.toContain("尚无订阅")
  })
})
