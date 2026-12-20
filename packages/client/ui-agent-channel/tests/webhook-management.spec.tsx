// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebhookManagement, WebhookPolicyEditor, parseWebhookEvents, type RegisterWebhookDraft, type WebhookRegistrationResult } from "../src/client/WebhookManagement.tsx"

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

  it("parses channel policy governance fields, updates all three as integers, and keeps backend errors local", async () => {
    const updates: unknown[] = []
    const onUpdate = vi.fn(async policy => { updates.push(policy) })
    await act(async () => { root.render(createElement(WebhookPolicyEditor, { policyJson: JSON.stringify({ webhookFailureThreshold: 3, webhookReplayCooldownMs: 5000, webhookMaxReplays: 1 }), onUpdate })) })
    expect(input("Webhook 自动停用阈值").value).toBe("3")
    expect(input("Webhook 重放冷却毫秒").value).toBe("5000")
    expect(input("Webhook 重放次数上限").value).toBe("1")
    expect(input("Webhook 自动探测间隔毫秒").value).toBe("0")
    await act(async () => {
      typeInto(input("Webhook 自动停用阈值"), "2")
      typeInto(input("Webhook 重放冷却毫秒"), "0")
      typeInto(input("Webhook 重放次数上限"), "0")
      typeInto(input("Webhook 自动探测间隔毫秒"), "2500")
      button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(invokedUpdate(onUpdate)).toEqual({ webhookFailureThreshold: 2, webhookReplayCooldownMs: 0, webhookMaxReplays: 0, webhookProbeIntervalMs: 2500 }); expect(button("更新 Webhook 治理策略").disabled).toBe(false) })
    expect(updates).toHaveLength(1)

    const rejection = vi.fn(async () => { throw new Error("forbidden: only a channel owner may update policy") })
    await act(async () => { root.render(createElement(WebhookPolicyEditor, { key: "rejection", policyJson: "{}", onUpdate: rejection })) })
    expect(input("Webhook 自动停用阈值").value).toBe("1")
    expect(input("Webhook 重放冷却毫秒").value).toBe("60000")
    expect(input("Webhook 重放次数上限").value).toBe("3")
    expect(input("Webhook 自动探测间隔毫秒").value).toBe("0")
    await act(async () => { typeInto(input("Webhook 自动停用阈值"), "0"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("自动停用阈值 必须是不小于 1 的整数") })
    expect(rejection).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Webhook 自动停用阈值"), "2"); typeInto(input("Webhook 重放次数上限"), "2.5"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("重放次数上限 必须是不小于 0 的整数") })
    expect(rejection).not.toHaveBeenCalled()
    await act(async () => { typeInto(input("Webhook 重放次数上限"), "2"); button("更新 Webhook 治理策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-webhook-policy-error]")?.textContent).toBe("forbidden: only a channel owner may update policy") })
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
