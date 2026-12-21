// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { ChannelPanel } from "../src/client/ChannelPanel.tsx"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container)
  ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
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

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
async function until(assertion: () => void, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) { if (Date.now() - start > timeoutMs) throw error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
  }
}
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === text)
  if (!(found instanceof HTMLButtonElement)) throw new Error(`missing button ${text}; got ${[...container.querySelectorAll("button")].map(b => b.textContent).join(" | ")}`)
  return found
}
function input(label: string): HTMLInputElement {
  const found = container.querySelector(`[aria-label=${JSON.stringify(label)}]`)
  if (!(found instanceof HTMLInputElement)) throw new Error(`missing input ${label}`)
  return found
}
function typeInto(element: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("native channel panel webhook administration wiring", () => {
  it("registers via PAT MCP, displays the one-time secret only in memory, refreshes inventory, hides the secret, and confirms deletion", async () => {
    let webhooks: any[] = []
    const actions: { action: string; args: Record<string, unknown> }[] = []
    const writes: { path: string; init?: RequestInit }[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(inputArg)); const method = init?.method ?? "GET"
      if (method === "POST") writes.push({ path: url.pathname, ...(init === undefined ? {} : { init }) })
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Webhook Admin" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "Webhook Admin" }, participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], usage: [], webhooks: [...webhooks], webhookDeliveries: [], cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init?.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        const { action, ...args } = rpc.params.arguments; actions.push({ action, args })
        let result: unknown
        if (action === "registerWebhook") {
          if (args["url"] === "https://receiver.example/new" && !("purpose" in args) && JSON.stringify(args["events"]) === JSON.stringify(["channel/message", "handoff/queued"])) {
            const view = { id: "WHK-9", workspaceId: "WS-1", channelId: "CHN-1", url: args["url"], events: args["events"], enabled: true, purpose: "business", createdBy: "USR-1", createdAt: 100, updatedAt: 100 }
            webhooks.push(view); result = { webhook: view, signingSecret: "whsec_ephemeral-browser-only-secret" }
          } else if (args["url"] === "https://hooks.example/alerts-ui" && args["purpose"] === "alerts" && JSON.stringify(args["events"]) === JSON.stringify(["*"])) {
            const view = { id: "WHK-10", workspaceId: "WS-1", channelId: "CHN-1", url: args["url"], events: ["*"], enabled: true, purpose: "alerts", createdBy: "USR-1", createdAt: 103, updatedAt: 103 }
            webhooks.push(view); result = { webhook: view, signingSecret: "whsec_alert-sink-memory-only" }
          } else throw new Error("unexpected register draft")
        } else if (action === "rotateWebhookSecret") {
          if (args["webhookId"] !== "WHK-9" || webhooks.length !== 1) throw new Error("unexpected rotation target")
          webhooks = webhooks.map(hook => hook.id === args["webhookId"] ? { ...hook, updatedAt: 101 } : hook)
          result = { webhook: webhooks[0], signingSecret: "whsec_rotated-browser-only-secret" }
        } else if (action === "setWebhookEnabled") {
          if (args["webhookId"] !== "WHK-9" || typeof args["enabled"] !== "boolean") throw new Error("unexpected enable target")
          webhooks = webhooks.map(hook => hook.id === args["webhookId"] ? { ...hook, enabled: args["enabled"], updatedAt: 102 } : hook)
          result = webhooks[0]
        } else if (action === "removeWebhook") {
          webhooks = webhooks.filter(hook => hook.id !== args["webhookId"]); result = true
        } else throw new Error(`unexpected action ${action}`)
        return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(result) }] } })
      }
      return json({ error: "unexpected route" }, 404)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")

    await act(async () => { root.render(createElement(ChannelPanel)) })
    expect(button("Matter 账号登录").disabled).toBe(true)
    expect(container.textContent).toContain("当前使用 PAT 暂存路径")
    expect(mocks.run).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Matter PAT"), "memory-owner-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Webhook Admin"); expect(mocks.run).toHaveBeenCalledTimes(1) })
    await act(async () => { button("CHN-1 · Webhook Admin").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("Webhook 管理"); expect(container.textContent).toContain("尚无订阅"); expect(input("Webhook 事件").value).toBe("*") })

    await act(async () => {
      typeInto(input("Webhook URL"), " https://receiver.example/new ")
      typeInto(input("Webhook 事件"), "channel/message, handoff/queued channel/message")
      button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    const secretValue = "whsec_ephemeral-browser-only-secret"
    await until(() => {
      expect(container.querySelector("[data-webhook-signing-secret=WHK-9]")).not.toBeNull()
      expect(input("Webhook 签名密钥 WHK-9").value).toBe(secretValue)
      expect(container.querySelector("[data-webhook-subscription=WHK-9]")?.textContent).toContain("WHK-9 · https://receiver.example/new · 事件 channel/message, handoff/queued · 启用")
    })
    expect(actions).toEqual([{ action: "registerWebhook", args: { channelId: "CHN-1", url: "https://receiver.example/new", events: ["channel/message", "handoff/queued"] } }])
    const registerWrite = writes.find(write => write.path === "/mcp")!
    expect(new Headers(registerWrite.init?.headers).get("authorization")).toBe("Bearer memory-owner-pat")
    expect(container.textContent).not.toContain(secretValue)
    expect(input("Webhook 签名密钥 WHK-9").type).toBe("text")
    expect(input("Webhook 签名密钥 WHK-9").readOnly).toBe(true)
    expect(input("Webhook URL").value).toBe("")
    expect(input("Webhook 事件").value).toBe("*")
    expect(input("Matter PAT").value).toBe("memory-owner-pat")
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    // The signing secret is held by the management component, not by the backend read or parent status.
    await act(async () => { button("隐藏签名密钥").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull() })
    const readsBeforeRefresh = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith("/api/v1/agent-channels")).length
    await act(async () => { button("刷新").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith("/api/v1/agent-channels")).length).toBeGreaterThan(readsBeforeRefresh)
      expect(container.textContent).toContain("WHK-9 · https://receiver.example/new")
      expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
      expect(container.textContent).not.toContain(secretValue)
    })

    const secret2 = "whsec_rotated-browser-only-secret"
    await act(async () => { button("轮换签名密钥 WHK-9").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(actions.filter(action => action.action === "rotateWebhookSecret")).toHaveLength(0)
    expect(container.querySelector("[data-webhook-confirm-rotate=WHK-9]")).not.toBeNull()
    expect(container.textContent).toContain("旧签名密钥立即不再用于后续投递")
    expect(container.textContent).toContain("订阅、投递记录与人工重放账本保留")
    await act(async () => { button("取消轮换").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(actions.filter(action => action.action === "rotateWebhookSecret")).toHaveLength(0)
    expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
    await act(async () => { button("轮换签名密钥 WHK-9").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { button("确认轮换 WHK-9").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions.filter(action => action.action === "rotateWebhookSecret")).toEqual([{ action: "rotateWebhookSecret", args: { channelId: "CHN-1", webhookId: "WHK-9" } }])
      expect(container.querySelector("[data-webhook-signing-secret=WHK-9]")).not.toBeNull()
      expect(input("Webhook 签名密钥 WHK-9").value).toBe(secret2)
      expect(container.textContent).toContain("WHK-9 · https://receiver.example/new · 事件 channel/message, handoff/queued · 启用")
    })
    expect(container.textContent).not.toContain(secret2)
    expect(container.textContent).not.toContain(secretValue)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    await act(async () => { button("隐藏签名密钥").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull() })

    await act(async () => { button("删除订阅 WHK-9").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(actions.filter(action => action.action === "removeWebhook")).toHaveLength(0)
    expect(container.querySelector("[data-webhook-confirm-remove=WHK-9]")).not.toBeNull()
    expect(container.textContent).toContain("将同时删除该订阅的投递记录，无法恢复")
    await act(async () => { button("确认删除 WHK-9").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions.filter(action => action.action === "removeWebhook")).toEqual([{ action: "removeWebhook", args: { channelId: "CHN-1", webhookId: "WHK-9" } }])
      expect(container.textContent).toContain("尚无订阅")
      expect(container.querySelector("[data-webhook-subscription=WHK-9]")).toBeNull()
      expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
    })
    expect(writes.filter(write => write.path === "/mcp").every(write => new Headers(write.init?.headers).get("authorization") === "Bearer memory-owner-pat")).toBe(true)
    // Register a dedicated alert-notification sink through the native form; the MCP call includes purpose=alerts and fixed wildcard events.
    const purposeSelect = container.querySelector('[aria-label="Webhook 用途"]') as HTMLSelectElement
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(purposeSelect, "alerts"); purposeSelect.dispatchEvent(new Event("change", { bubbles: true })) })
    expect(container.querySelector('[aria-label="Webhook 事件"]')).toBeNull()
    await act(async () => { typeInto(input("Webhook URL"), "https://hooks.example/alerts-ui"); button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions.filter(action => action.action === "registerWebhook").at(-1)).toEqual({ action: "registerWebhook", args: { channelId: "CHN-1", url: "https://hooks.example/alerts-ui", events: ["*"], purpose: "alerts" } })
      expect(container.querySelector('[data-webhook-subscription="WHK-10"] span')?.textContent).toContain("告警通知 · 启用")
      expect(container.querySelector("[data-webhook-signing-secret=WHK-10]")).not.toBeNull()
      expect(input("Webhook 签名密钥 WHK-10").readOnly).toBe(true)
    })
    expect(container.textContent).not.toContain("whsec_alert-sink-memory-only")
    expect((container.querySelector('[aria-label="Webhook 用途"]') as HTMLSelectElement).value).toBe("business")
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it("reflects an auto-disabled subscription from GET and re-enables it only through owner MCP", async () => {
    let webhooks: any[] = [{ id: "WHK-10", workspaceId: "WS-1", channelId: "CHN-1", url: "https://receiver.example/disabled", events: ["channel/message"], enabled: false, consecutiveFailures: 1, createdBy: "USR-1", createdAt: 90, updatedAt: 100 }]
    let alerts: any[] = [{ id: "WHA-2", channelId: "CHN-1", webhookId: "WHK-10", kind: "probe_failed", at: 200, probeAttempt: 1, probeFailures: 1, nominalDelayMs: 200, jitterMs: -40, delayMs: 160, capped: false, nextProbeAt: 360, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" }, { id: "WHA-1", channelId: "CHN-1", webhookId: "WHK-10", kind: "auto_disabled", at: 100, deliveryId: "WHK-10:1", eventType: "channel/message", attemptCount: 1, consecutiveFailures: 1, threshold: 1, nextProbeAt: 200, lastHttpStatus: 400, lastError: "http_400", reason: "dead_delivery" }]
    const actions: { action: string; args: Record<string, unknown> }[] = []
    const writes: { path: string; init?: RequestInit }[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(inputArg)); const method = init?.method ?? "GET"
      if (method === "POST") writes.push({ path: url.pathname, ...(init === undefined ? {} : { init }) })
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Auto Disabled" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "Auto Disabled" }, participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], usage: [], webhooks: [...webhooks], webhookDeliveries: [{ id: "WHK-10:1", subscriptionId: "WHK-10", channelId: "CHN-1", eventSeq: 1, eventType: "channel/message", status: "dead", attemptCount: 1, nextAttemptAt: 100, lastAttemptAt: 100, lastHttpStatus: 400, lastError: "http_400", replayCount: 0 }], webhookAlerts: [...alerts], cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init?.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        const { action, ...args } = rpc.params.arguments; actions.push({ action, args })
        let result: unknown
        if (action === "acknowledgeWebhookAlert") {
          if (args["channelId"] !== "CHN-1" || args["alertId"] !== "WHA-2") throw new Error("unexpected acknowledgement arguments")
          alerts = alerts.map(alert => alert.id === "WHA-2" ? { ...alert, acknowledgedAt: 101, acknowledgedBy: "USR-1" } : alert)
          result = alerts.find(alert => alert.id === "WHA-2")
        } else if (action === "setWebhookEnabled") {
          if (args["channelId"] !== "CHN-1" || args["webhookId"] !== "WHK-10" || args["enabled"] !== true) throw new Error("unexpected enable arguments")
          webhooks = webhooks.map(hook => hook.id === "WHK-10" ? { ...hook, enabled: true, consecutiveFailures: 0, updatedAt: 101 } : hook); result = webhooks[0]
        } else throw new Error(`unexpected action ${action}`)
        return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(result) }] } })
      }
      return json({ error: "unexpected route" }, 404)
    })
    vi.stubGlobal("fetch", fetchImpl)
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await act(async () => { typeInto(input("Matter PAT"), "memory-owner-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Auto Disabled") })
    await act(async () => { button("CHN-1 · Auto Disabled").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector("[data-webhook-subscription=WHK-10]")?.getAttribute("data-webhook-enabled")).toBe("false")
      expect(container.querySelector("[data-webhook-subscription=WHK-10] span")?.textContent).toContain("停用 · 连续终态失败 1")
      expect(button("重新启用 WHK-10")).toBeTruthy()
      expect(container.querySelector("[data-webhook-delivery=WHK-10\\:1]")?.getAttribute("data-status")).toBe("dead")
      expect(container.querySelector("[data-webhook-replay]")).not.toBeNull()
      expect([...container.querySelectorAll("[data-webhook-alert]")].map(row => row.getAttribute("data-webhook-alert"))).toEqual(["WHA-2", "WHA-1"])
      expect(container.querySelector("[data-webhook-alert=WHA-2]")?.textContent).toContain("等待 160ms（基准 200，抖动 -40，上限未触达）")
      expect(container.querySelector("[data-webhook-alert=WHA-1]")?.textContent).toContain("自动停用 · 连续终态失败 1/1")
    })
    await act(async () => { button("重新启用 WHK-10").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions).toEqual([{ action: "setWebhookEnabled", args: { channelId: "CHN-1", webhookId: "WHK-10", enabled: true } }])
      expect(container.querySelector("[data-webhook-subscription=WHK-10]")?.getAttribute("data-webhook-enabled")).toBe("true")
      expect(container.querySelector("[data-webhook-subscription=WHK-10] span")?.textContent).toContain("启用")
      expect(container.querySelector("[data-webhook-enable]")).toBeNull()
      expect(container.textContent).toContain("WHK-10:1 · channel/message · dead · attempt 1 · HTTP 400 · http_400")
    })
    expect(writes.filter(write => write.path === "/mcp")).toHaveLength(1)
    expect(new Headers(writes[0]?.init?.headers).get("authorization")).toBe("Bearer memory-owner-pat")
    // Owner acknowledges the newest alert via MCP; revision refresh replaces the button with immutable acknowledgement metadata.
    await act(async () => { button("确认告警 WHA-2").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions.at(-1)).toEqual({ action: "acknowledgeWebhookAlert", args: { channelId: "CHN-1", alertId: "WHA-2" } })
      expect(actions.filter(action => action.action === "acknowledgeWebhookAlert")).toHaveLength(1)
      expect(container.querySelector('[data-webhook-alert="WHA-2"]')?.getAttribute("data-alert-acknowledged")).toBe("true")
      expect(container.querySelector('[data-webhook-alert="WHA-2"]')?.textContent).toContain("已确认 USR-1 @ 101")
      expect(container.querySelector('[data-webhook-alert-ack="WHA-2"]')).toBeNull()
      expect(container.querySelector('[data-webhook-alert="WHA-1"]')?.getAttribute("data-alert-acknowledged")).toBe("false")
    })
    expect(button("确认告警 WHA-1")).toBeTruthy()
    expect(writes.filter(write => write.path === "/mcp")).toHaveLength(2)
    expect(writes.every(write => new Headers(write.init?.headers).get("authorization") === "Bearer memory-owner-pat")).toBe(true)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})
