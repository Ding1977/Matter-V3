// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebhookManagement, WebhookPolicyEditor, formatWebhookAlert, parseWebhookEvents, type RegisterWebhookDraft, type WebhookRegistrationResult } from "../src/client/WebhookManagement.tsx"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const hook = { id: "WHK-1", url: "https://receiver.example/hook", events: ["channel/message"], enabled: true }
const result: WebhookRegistrationResult = { webhook: { id: "WHK-9", url: "https://receiver.example/new", events: ["channel/message", "handoff/queued"], enabled: true }, signingSecret: "whsec_test-only-one-time-secret" }
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => { root.unmount() }); container.remove(); vi.restoreAllMocks() })

async function until(assertion: () => void, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) {
      if (Date.now() - start > timeoutMs) throw error
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
  }
}
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === text)
  if (!(found instanceof HTMLButtonElement)) throw new Error(`missing button ${text}`)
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

function invokedUpdate(mock: ReturnType<typeof vi.fn>): unknown { return mock.mock.calls.at(-1)?.[0] }

describe("native webhook management controls", () => {
  it("parses comma/whitespace event filters, defaults to wildcard, removes duplicates", () => {
    expect(parseWebhookEvents("")).toEqual(["*"])
    expect(parseWebhookEvents("  ,  ")).toEqual(["*"])
    expect(parseWebhookEvents("*")).toEqual(["*"])
    expect(parseWebhookEvents("channel/message, handoff/queued channel/message")).toEqual(["channel/message", "handoff/queued"])
  })

  it("registers through the callback, reveals the signing secret once in read-only text, hides it, and resets the form", async () => {
    const drafts: RegisterWebhookDraft[] = []
    await act(async () => {
      root.render(createElement(WebhookManagement, {
        webhooks: [], deliveries: [], onReplay: () => { throw new Error("must not replay") },
        onRegister: async draft => { drafts.push(draft); return result }, onRotate: async () => { throw new Error("must not rotate") }, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") }, onRemove: async () => false,
      }))
    })
    expect(input("Webhook URL").type).toBe("url")
    expect(input("Webhook 事件").value).toBe("*")
    expect(container.textContent).toContain("Webhook 管理")
    expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
    await act(async () => {
      typeInto(input("Webhook URL"), "  https://receiver.example/new  ")
      typeInto(input("Webhook 事件"), "channel/message, handoff/queued")
      button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => {
      expect(container.querySelector("[data-webhook-signing-secret]")).not.toBeNull()
      expect(input("Webhook 签名密钥 WHK-9").value).toBe(result.signingSecret)
      expect(input("Webhook URL").value).toBe("")
      expect(input("Webhook 事件").value).toBe("*")
    })
    expect(drafts).toEqual([{ url: "https://receiver.example/new", events: ["channel/message", "handoff/queued"] }])
    const notice = container.querySelector("[data-webhook-signing-secret]")!
    expect(notice.getAttribute("data-webhook-signing-secret")).toBe("WHK-9")
    expect(notice.textContent).toContain("签名密钥只显示一次")
    expect(notice.textContent).toContain("关闭提示、切换频道或离开面板后无法再次查看")
    expect(notice.textContent).not.toContain(result.signingSecret)
    expect(container.textContent).not.toContain(result.signingSecret)
    const secretInput = input("Webhook 签名密钥 WHK-9")
    expect(secretInput.type).toBe("text")
    expect(secretInput.readOnly).toBe(true)
    expect(secretInput.getAttribute("autocomplete")).toBe("off")
    expect(secretInput.getAttribute("data-webhook-secret-value")).toBe("true")
    await act(async () => { button("隐藏签名密钥").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
      expect(container.querySelector(`[aria-label="Webhook 签名密钥 WHK-9"]`)).toBeNull()
      expect(container.textContent).not.toContain("签名密钥只显示一次")
    })
  })

  it("shows callback refusals and keeps the draft editable without revealing any secret", async () => {
    const onRegister = vi.fn(async () => { throw new Error("webhook URL must use https or loopback http") })
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister, onRotate: async () => { throw new Error("must not rotate") }, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") }, onRemove: async () => false }))
    })
    await act(async () => {
      typeInto(input("Webhook URL"), "http://receiver.example/not-loopback")
      typeInto(input("Webhook 事件"), "channel/message")
      button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => {
      expect(container.querySelector("[data-webhook-error]")?.textContent).toBe("webhook URL must use https or loopback http")
      expect(button("注册 Webhook").disabled).toBe(false)
    })
    expect(onRegister).toHaveBeenCalledWith({ url: "http://receiver.example/not-loopback", events: ["channel/message"] })
    expect(input("Webhook URL").value).toBe("http://receiver.example/not-loopback")
    expect(input("Webhook 事件").value).toBe("channel/message")
    expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()
    expect(container.querySelector("[data-webhook-delivery]")).toBeNull()

    await act(async () => { typeInto(input("Webhook URL"), "  "); button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-error]")?.textContent).toBe("Webhook URL 不能为空") })
    expect(onRegister).toHaveBeenCalledTimes(1)
  })

  it("requires an explicit second confirmation before deleting a subscription and cancels safely", async () => {
    const removed: string[] = []
    const onRemove = vi.fn(async (id: string) => { removed.push(id); return true })
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [hook, { ...hook, id: "WHK-2", url: "https://receiver.example/two" }], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") }, onRemove }))
    })
    await act(async () => { button("删除订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onRemove).not.toHaveBeenCalled()
    expect(container.textContent).toContain("将同时删除该订阅的投递记录，无法恢复")
    expect(button("确认删除 WHK-1")).toBeTruthy()
    await act(async () => { button("取消删除").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onRemove).not.toHaveBeenCalled()
    expect(container.querySelector("[data-webhook-confirm-remove]")).toBeNull()
    expect(button("删除订阅 WHK-1")).toBeTruthy()

    await act(async () => { button("删除订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { button("确认删除 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(onRemove).toHaveBeenCalledTimes(1)
      expect(onRemove).toHaveBeenCalledWith("WHK-1")
      expect(container.querySelector("[data-webhook-confirm-remove]")).toBeNull()
      expect(button("删除订阅 WHK-1")).toBeTruthy()
    })
    expect(removed).toEqual(["WHK-1"])
    expect(container.querySelector("[data-webhook-remove=WHK-2]")).not.toBeNull()
  })

  it("surfaces removal failures while retaining the subscription and its inventory", async () => {
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") }, onRemove: async () => { throw new Error("forbidden: only a channel owner may remove this webhook") } }))
    })
    await act(async () => { button("删除订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { button("确认删除 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector("[data-webhook-error]")?.textContent).toBe("forbidden: only a channel owner may remove this webhook")
      expect(button("确认删除 WHK-1").disabled).toBe(false)
      expect(container.querySelector("[data-webhook-subscription=WHK-1]")?.textContent).toContain(hook.url)
    })
  })

  it("requires confirmation before rotating the one-time signing secret and replaces the notice with the new value", async () => {
    const rotatedResult: WebhookRegistrationResult = { webhook: { id: "WHK-1", url: hook.url, events: hook.events, enabled: true }, signingSecret: "whsec_replacement-one-time-secret" }
    const onRotate = vi.fn(async (_id: string) => rotatedResult)
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: async () => { throw new Error("must not enable") }, onRemove: async () => true }))
    })
    expect(button("轮换签名密钥 WHK-1")).toBeTruthy()
    expect(onRotate).not.toHaveBeenCalled()
    await act(async () => { button("轮换签名密钥 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onRotate).not.toHaveBeenCalled()
    expect(container.textContent).toContain("旧签名密钥立即不再用于后续投递")
    expect(container.textContent).toContain("订阅、投递记录与人工重放账本保留")
    expect(button("确认轮换 WHK-1")).toBeTruthy()
    await act(async () => { button("取消轮换").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(onRotate).not.toHaveBeenCalled()
    expect(container.querySelector("[data-webhook-confirm-rotate]")).toBeNull()
    expect(button("轮换签名密钥 WHK-1")).toBeTruthy()
    expect(container.querySelector("[data-webhook-signing-secret]")).toBeNull()

    await act(async () => { button("轮换签名密钥 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { button("确认轮换 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(onRotate).toHaveBeenCalledTimes(1)
      expect(onRotate).toHaveBeenCalledWith("WHK-1")
      expect(container.querySelector("[data-webhook-signing-secret=WHK-1]")).not.toBeNull()
      expect(input("Webhook 签名密钥 WHK-1").value).toBe(rotatedResult.signingSecret)
      expect(container.querySelector("[data-webhook-confirm-rotate]")).toBeNull()
      expect(button("轮换签名密钥 WHK-1").disabled).toBe(false)
    })
    expect(container.textContent).toContain("签名密钥只显示一次")
    expect(container.textContent).not.toContain(rotatedResult.signingSecret)
    expect(container.textContent).not.toContain(result.signingSecret)
    expect(container.querySelector("[data-webhook-subscription=WHK-1]")?.textContent).toContain(hook.url)
  })

  it("shows stop state and invokes only the owner enable callback for an auto-disabled subscription", async () => {
    const disabled = { ...hook, enabled: false, consecutiveFailures: 3, probeFailures: 1, nextProbeAt: 1234 }
    const onSetEnabled = vi.fn(async (_id: string, _enabled: boolean) => ({ ...disabled, enabled: true, consecutiveFailures: 0 }))
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [disabled], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled, onRemove: async () => true }))
    })
    expect(container.querySelector("[data-webhook-subscription=WHK-1]")?.getAttribute("data-webhook-enabled")).toBe("false")
    expect(container.querySelector("[data-webhook-subscription=WHK-1] span")?.textContent).toBe(`${hook.id} · ${hook.url} · 事件 channel/message · 停用 · 连续终态失败 3 · 探测失败 1 · 自动探测待执行`)
    expect(onSetEnabled).not.toHaveBeenCalled()
    await act(async () => { button("重新启用 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(onSetEnabled).toHaveBeenCalledTimes(1)
      expect(onSetEnabled).toHaveBeenCalledWith("WHK-1", true)
      expect(button("重新启用 WHK-1").disabled).toBe(false)
      expect(container.querySelector("[data-webhook-error]")).toBeNull()
    })
    // The component is a projection: it does not flip its own inventory row. The parent refreshes GET state after MCP success.
    expect(container.querySelector("[data-webhook-subscription=WHK-1]")?.getAttribute("data-webhook-enabled")).toBe("false")
  })

  it("does not call enable for an already enabled subscription and surfaces a failed recovery without losing inventory", async () => {
    const enabledOnSet = vi.fn(async () => ({ ...hook }))
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: enabledOnSet, onRemove: async () => true }))
    })
    expect(container.querySelector("[data-webhook-enable]")).toBeNull()
    expect(enabledOnSet).not.toHaveBeenCalled()

    const failing = vi.fn(async () => { throw new Error("forbidden: only a channel owner may enable this webhook") })
    await act(async () => {
      root.render(createElement(WebhookManagement, { webhooks: [{ ...hook, enabled: false }], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => { throw new Error("must not update") }, onSetEnabled: failing, onRemove: async () => true }))
    })
    await act(async () => { button("重新启用 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-error]")?.textContent).toBe("forbidden: only a channel owner may enable this webhook") })
    expect(failing).toHaveBeenCalledWith("WHK-1", true)
    expect(container.querySelector("[data-webhook-subscription=WHK-1]")?.getAttribute("data-webhook-enabled")).toBe("false")
  })

  it("parses bounded probe backoff/jitter governance fields, updates them as integers, and keeps validation/backend errors local", async () => {
    const updates: unknown[] = []
    const onUpdate = vi.fn(async policy => { updates.push(policy) })
    await act(async () => { root.render(createElement(WebhookPolicyEditor, { policyJson: JSON.stringify({ webhookFailureThreshold: 3, webhookReplayCooldownMs: 5000, webhookMaxReplays: 1, webhookProbeIntervalMs: 2500 }), onUpdate })) })
    expect(input("Webhook 自动停用阈值").value).toBe("3")
    expect(input("Webhook 重放冷却毫秒").value).toBe("5000")
    expect(input("Webhook 重放次数上限").value).toBe("1")
    expect(input("Webhook 自动探测间隔毫秒").value).toBe("2500")
    // Missing explicit max uses dynamic default max(base, one hour); missing jitter uses 20%.
    expect(input("Webhook 最大探测间隔毫秒").value).toBe("3600000")
    expect(input("Webhook 探测抖动百分比").value).toBe("20")
    await act(async () => {
      typeInto(input("Webhook 自动停用阈值"), "2")
      typeInto(input("Webhook 重放冷却毫秒"), "0")
      typeInto(input("Webhook 重放次数上限"), "0")
      typeInto(input("Webhook 自动探测间隔毫秒"), "2500")
      typeInto(input("Webhook 最大探测间隔毫秒"), "10000")
      typeInto(input("Webhook 探测抖动百分比"), "35")
      button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(invokedUpdate(onUpdate)).toEqual({ webhookFailureThreshold: 2, webhookReplayCooldownMs: 0, webhookMaxReplays: 0, webhookProbeIntervalMs: 2500, webhookProbeMaxIntervalMs: 10000, webhookProbeJitterPercent: 35 }); expect(button("更新 Webhook 治理策略").disabled).toBe(false) })
    expect(updates).toHaveLength(1)

    const rejection = vi.fn(async () => { throw new Error("forbidden: only a channel owner may update policy") })
    await act(async () => { root.render(createElement(WebhookPolicyEditor, { key: "rejection", policyJson: "{}", onUpdate: rejection })) })
    expect(input("Webhook 自动停用阈值").value).toBe("1")
    expect(input("Webhook 重放冷却毫秒").value).toBe("60000")
    expect(input("Webhook 重放次数上限").value).toBe("3")
    expect(input("Webhook 自动探测间隔毫秒").value).toBe("0")
    expect(input("Webhook 最大探测间隔毫秒").value).toBe("3600000")
    expect(input("Webhook 探测抖动百分比").value).toBe("20")
    await act(async () => { typeInto(input("Webhook 自动停用阈值"), "0"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("自动停用阈值 必须是不小于 1 的整数") })
    expect(rejection).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Webhook 自动停用阈值"), "2"); typeInto(input("Webhook 重放次数上限"), "2.5"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("重放次数上限 必须是不小于 0 的整数") })
    expect(rejection).not.toHaveBeenCalled()
    // Local validation rejects jitter outside 0..100 and a cap smaller than a positive base interval before calling backend.
    await act(async () => { typeInto(input("Webhook 重放次数上限"), "2"); typeInto(input("Webhook 自动探测间隔毫秒"), "2500"); typeInto(input("Webhook 最大探测间隔毫秒"), "1000"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("最大探测间隔必须不小于自动探测间隔") })
    expect(rejection).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Webhook 最大探测间隔毫秒"), "5000"); typeInto(input("Webhook 探测抖动百分比"), "101"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("探测抖动百分比必须在 0 到 100 之间") })
    expect(rejection).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Webhook 探测抖动百分比"), "0"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("forbidden: only a channel owner may update policy") })
    expect(rejection).toHaveBeenCalledWith({ webhookFailureThreshold: 2, webhookReplayCooldownMs: 60000, webhookMaxReplays: 2, webhookProbeIntervalMs: 2500, webhookProbeMaxIntervalMs: 5000, webhookProbeJitterPercent: 0 })
  })

  it("projects newest-first non-secret webhook alert history with bounded backoff/jitter metadata and no extra controls", async () => {
    const alerts = [
      { id: "WHA-4", webhookId: "WHK-1", kind: "probe_recovered", at: 5000, probeAttempt: 5, failedProbes: 4, lastHttpStatus: 204, reason: "probe_succeeded" },
      { id: "WHA-3", webhookId: "WHK-1", kind: "probe_failed", at: 3000, probeAttempt: 2, probeFailures: 2, nominalDelayMs: 2000, jitterMs: 499, delayMs: 2499, capped: false, nextProbeAt: 5499, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" },
      { id: "WHA-2", webhookId: "WHK-1", kind: "probe_failed", at: 2000, probeAttempt: 1, probeFailures: 1, nominalDelayMs: 1000, jitterMs: -250, delayMs: 750, capped: true, nextProbeAt: 2750, lastHttpStatus: 503, lastError: "http_503", reason: "probe_failed" },
      { id: "WHA-1", webhookId: "WHK-1", kind: "auto_disabled", at: 1000, deliveryId: "WHK-1:9", eventType: "channel/message", attemptCount: 1, consecutiveFailures: 3, threshold: 3, nextProbeAt: 2000, lastHttpStatus: 400, lastError: "http_400", reason: "dead_delivery" },
    ] as const
    await act(async () => { root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], webhookAlerts: alerts, onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => hook, onSetEnabled: async () => hook, onRemove: async () => true })) })
    const rows = [...container.querySelectorAll("[data-webhook-alert]")]
    expect(rows.map(row => [row.getAttribute("data-webhook-alert"), row.getAttribute("data-alert-kind")])).toEqual([["WHA-4", "probe_recovered"], ["WHA-3", "probe_failed"], ["WHA-2", "probe_failed"], ["WHA-1", "auto_disabled"]])
    expect(rows[0]?.textContent).toBe("5000 · WHK-1 · 自动探测恢复 · 探测 #5 · 此前连续失败 4 · HTTP 204")
    expect(rows[1]?.textContent).toContain("等待 2499ms（基准 2000，抖动 +499，上限未触达）")
    expect(rows[1]?.textContent).toContain("下次探测 5499 · HTTP 503 · http_503")
    expect(rows[2]?.textContent).toContain("抖动 -250，上限已触达")
    expect(rows[3]?.textContent).toBe("1000 · WHK-1 · 自动停用 · 连续终态失败 3/3 · 投递 WHK-1:9 尝试 1 · HTTP 400 · http_400 · 下次探测 2000")
    expect(formatWebhookAlert(alerts[1])).toBe(rows[1]?.textContent)
    expect(formatWebhookAlert({ id: "WHA-X", webhookId: "WHK-1", kind: "future_kind", at: 7 })).toBe("7 · WHK-1 · future_kind")
    expect(container.querySelector("[data-webhook-alerts]")?.textContent).toContain("服务端每频道最多保留 200 条")
    // Alert history is read-only projection: no buttons are added inside the alert section.
    expect(container.querySelectorAll("[data-webhook-alerts] button")).toHaveLength(0)
    expect(container.querySelectorAll("[data-webhook-subscription]")).toHaveLength(1)
    await act(async () => { root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async () => hook, onSetEnabled: async () => hook, onRemove: async () => true })) })
    expect(container.querySelector("[data-webhook-alerts]")).toBeNull()
  })

  it("registers dedicated alert-notification sinks with fixed wildcard events, labels them, and invokes only the acknowledgement callback for unacknowledged alerts", async () => {
    const alerts = [
      { id: "WHA-3", webhookId: "WHK-2", kind: "probe_recovered", at: 4000, probeAttempt: 3, failedProbes: 2, lastHttpStatus: 204, reason: "probe_succeeded", acknowledgedAt: 4500, acknowledgedBy: "USR-1" },
      { id: "WHA-2", webhookId: "WHK-2", kind: "auto_disabled", at: 2000, deliveryId: "WHK-2:7", attemptCount: 1, consecutiveFailures: 1, threshold: 1, lastHttpStatus: 400, lastError: "http_400", reason: "dead_delivery" },
    ] as const
    const alertHook = { id: "WHK-2", url: "https://hooks.example/alerts", events: ["*"], enabled: true, purpose: "alerts" as const }
    const businessHook = { id: "WHK-1", url: "https://receiver.example/business", events: ["channel/message"], enabled: true, purpose: "business" as const }
    const drafts: RegisterWebhookDraft[] = []
    const alertsAcknowledged: string[] = []
    const alertResult: WebhookRegistrationResult = { webhook: { id: "WHK-8", url: "https://hooks.example/new-alerts", events: ["*"], enabled: true, purpose: "alerts" }, signingSecret: "whsec_alert-sink-once" }
    await act(async () => {
      root.render(createElement(WebhookManagement, {
        webhooks: [businessHook, alertHook], deliveries: [], webhookAlerts: alerts,
        onReplay: () => {}, onRegister: async draft => { drafts.push(draft); return alertResult }, onRotate: async () => alertResult, onUpdate: async () => alertHook, onSetEnabled: async () => alertHook, onRemove: async () => true,
        onAcknowledge: async alertId => { alertsAcknowledged.push(alertId) },
      }))
    })
    expect(container.querySelector('[data-webhook-subscription="WHK-2"] span')?.textContent).toContain("WHK-2 · https://hooks.example/alerts · 告警通知 · 启用")
    expect(container.querySelector('[data-webhook-subscription="WHK-1"] span')?.textContent).toContain("事件 channel/message · 启用")
    const alertRows = [...container.querySelectorAll("[data-webhook-alert]")]
    expect(alertRows.map(row => [row.getAttribute("data-webhook-alert"), row.getAttribute("data-alert-acknowledged")])).toEqual([["WHA-3", "true"], ["WHA-2", "false"]])
    expect(alertRows[0]?.textContent).toContain("自动探测恢复 · 探测 #3 · 此前连续失败 2 · HTTP 204 · 已确认 USR-1 @ 4500")
    expect(container.querySelector('[data-webhook-alert-ack="WHA-3"]')).toBeNull()
    await act(async () => { button("确认告警 WHA-2").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(alertsAcknowledged).toEqual(["WHA-2"]) })
    const purposeSelect = container.querySelector('[aria-label="Webhook 用途"]') as HTMLSelectElement
    expect(purposeSelect.value).toBe("business")
    expect(input("Webhook 事件").value).toBe("*")
    await act(async () => {
      typeInto(input("Webhook 事件"), "channel/message")
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(purposeSelect, "alerts")
      purposeSelect.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(container.querySelector('[aria-label="Webhook 事件"]')).toBeNull()
    expect(container.textContent).toContain("告警通知订阅只接收非秘密内部运维告警事件")
    await act(async () => { typeInto(input("Webhook URL"), " https://hooks.example/new-alerts "); button("注册 Webhook").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(drafts).toEqual([{ url: "https://hooks.example/new-alerts", events: ["*"], purpose: "alerts" }]); expect(container.querySelector("[data-webhook-signing-secret]")?.getAttribute("data-webhook-signing-secret")).toBe("WHK-8") })
    // Successful registration resets purpose to business and restores editable event filters; secret stays only in read-only notice memory.
    expect((container.querySelector('[aria-label="Webhook 用途"]') as HTMLSelectElement).value).toBe("business")
    expect(input("Webhook 事件").value).toBe("*")
    expect(input("Webhook 签名密钥 WHK-8").readOnly).toBe(true)
    expect(container.querySelector("[data-webhook-signing-secret]")?.textContent).not.toContain(alertResult.signingSecret)
    // Editing an alert sink hides its fixed event filter and sends only URL plus ["*"].
    const edits: { id: string; draft: RegisterWebhookDraft }[] = []
    await act(async () => {
      root.render(createElement(WebhookManagement, { key: "edit-alert", webhooks: [businessHook, alertHook], deliveries: [], onReplay: () => {}, onRegister: async () => alertResult, onRotate: async () => alertResult, onUpdate: async (id, draft) => { edits.push({ id, draft }); return { ...alertHook, url: draft.url } }, onSetEnabled: async () => alertHook, onRemove: async () => true }))
    })
    await act(async () => { button("编辑订阅 WHK-2").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(container.querySelector('[aria-label="编辑 Webhook 事件 WHK-2"]')).toBeNull()
    expect(container.textContent).toContain("告警通知仅可编辑目标 URL，事件固定为 *")
    await act(async () => { typeInto(input("编辑 Webhook URL WHK-2"), "https://hooks.example/alerts-v2"); button("保存订阅 WHK-2").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(edits).toEqual([{ id: "WHK-2", draft: { url: "https://hooks.example/alerts-v2", events: ["*"] } }]) })
  })

  it("edits only URL and event filter with save/cancel and refreshes from projection", async () => {
    let seen: any[] = []
    const updatedView = { ...hook, url: "https://receiver.example/updated", events: ["handoff/queued", "channel/message"] }
    await act(async () => { root.render(createElement(WebhookManagement, { webhooks: [hook], deliveries: [], onReplay: () => {}, onRegister: async () => result, onRotate: async () => result, onUpdate: async (id, draft) => { seen.push([id, draft]); return updatedView }, onSetEnabled: async () => hook, onRemove: async () => true })) })
    await act(async () => { button("编辑订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(input("编辑 Webhook URL WHK-1").value).toBe(hook.url)
    expect(input("编辑 Webhook 事件 WHK-1").value).toBe("channel/message")
    expect(container.textContent).toContain("仅改目标 URL/事件过滤")
    await act(async () => { button("取消编辑").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(seen).toHaveLength(0)
    await act(async () => { button("编辑订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { typeInto(input("编辑 Webhook URL WHK-1"), " https://receiver.example/updated "); typeInto(input("编辑 Webhook 事件 WHK-1"), "handoff/queued, channel/message handoff/queued"); button("保存订阅 WHK-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(seen).toEqual([["WHK-1", { url: "https://receiver.example/updated", events: ["handoff/queued", "channel/message"] }]]) })
  })
})
