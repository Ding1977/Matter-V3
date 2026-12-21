// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { ChannelPanel, DispatcherHealth, RUNTIME_CONFIG_GLOBAL, type DispatcherHealthView } from "../src/client/ChannelPanel.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

async function until(assertion: () => void, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) { if (Date.now() - start > timeoutMs) throw error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
  }
}

describe("read-only dispatcher leader health", () => {
  it("renders active, expired, released and unclaimed projections without controls and omits absent owner projections", async () => {
    await act(async () => { root.render(createElement(DispatcherHealth, {})) })
    expect(container.firstChild).toBeNull()
    const base = { observedAt: 2_000, leaderId: "dispatcher-abc", fencingToken: 1, leaseExpiresAt: 7_000, acquiredAt: 1_000, renewedAt: 2_000 }
    const active: DispatcherHealthView = { ...base, state: "active", remainingMs: 5_000 }
    await act(async () => { root.render(createElement(DispatcherHealth, { health: active })) })
    const section = container.querySelector('[data-dispatcher-health="active"]')
    expect(section?.getAttribute("aria-label")).toBe("Webhook Dispatcher Leader 健康")
    expect(section?.querySelector("h4")?.textContent).toBe("Webhook Dispatcher · Leader 健康")
    expect(section?.querySelector('[data-dispatcher-state="active"]')?.textContent).toContain("主节点活跃")
    expect(section?.textContent).toContain("观测时刻 2000 · 剩余租期 5000 ms")
    expect(section?.querySelector('[data-dispatcher-leader="dispatcher-abc"]')?.textContent).toBe("主节点标识 dispatcher-abc · fencing token 1")
    expect(section?.textContent).toContain("租约到期 7000 · 获得 1000 · 最近续租 2000")
    expect(section?.textContent).toContain("只读治理投影")
    expect(section?.textContent).toContain("不参与选主或发送")
    expect(section?.querySelectorAll("button, input, form, a")).toHaveLength(0)

    await act(async () => { root.render(createElement(DispatcherHealth, { health: { ...active, state: "expired", remainingMs: 0 } })) })
    expect(container.querySelector('[data-dispatcher-health="expired"]')?.textContent).toContain("主节点租约已过期")
    expect(container.querySelector('[data-dispatcher-health="expired"]')?.textContent).toContain("剩余租期 0 ms")
    expect(container.querySelector('[data-dispatcher-health="expired"]')?.textContent).toContain("fencing token 1")

    await act(async () => { root.render(createElement(DispatcherHealth, { health: { ...active, state: "released", remainingMs: 0, leaseExpiresAt: 0 } })) })
    expect(container.querySelector('[data-dispatcher-health="released"]')?.textContent).toContain("主节点已释放，等待接任")

    await act(async () => { root.render(createElement(DispatcherHealth, { health: { state: "unclaimed", observedAt: 2_000, remainingMs: 0 } })) })
    const unclaimed = container.querySelector('[data-dispatcher-health="unclaimed"]')
    expect(unclaimed?.textContent).toContain("尚无主节点租约")
    expect(unclaimed?.querySelector("[data-dispatcher-leader]")).toBeNull()
    expect(unclaimed?.textContent).not.toContain("租约到期")
    await act(async () => { root.render(createElement(DispatcherHealth, { health: { ...active, remainingMs: -50 } })) })
    expect(container.textContent).toContain("剩余租期 0 ms")
  })

  it("is wired to GET detail owner projection in the native ChannelPanel without browser storage", async () => {
    ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    const requested: string[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request) => {
      const url = new URL(String(inputArg)); requested.push(url.pathname)
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-GOV", name: "Leader Governance" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-GOV") return json({ ok: true, result: {
        channel: { id: "CHN-GOV", name: "Leader Governance", policyJson: "{}" },
        participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], usage: [], approvals: [], webhooks: [], webhookDeliveries: [], webhookAlerts: [],
        dispatcherHealth: { state: "active", observedAt: 1_793_000_000_000, remainingMs: 24_500, leaderId: "dispatcher-live-1", fencingToken: 9, leaseExpiresAt: 1_793_000_024_500, acquiredAt: 1_793_000_000_000, renewedAt: 1_793_000_000_000 },
        cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-GOV/messages") return json({ ok: true, result: { messages: [] } })
      throw new Error(`unexpected route ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    await act(async () => { root.render(createElement(ChannelPanel)) })
    const input = container.querySelector('[aria-label="Matter PAT"]') as HTMLInputElement
    const connect = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === "连接") as HTMLButtonElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "memory-governance-pat")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      connect.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    let channelButton: HTMLButtonElement | undefined
    await until(() => {
      channelButton = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("CHN-GOV")) as HTMLButtonElement | undefined
      expect(channelButton).toBeDefined()
    })
    await act(async () => { channelButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector('[data-dispatcher-health="active"]')).not.toBeNull() })
    const section = container.querySelector('[data-dispatcher-health="active"]')
    expect(section?.textContent).toContain("主节点活跃 · 观测时刻 1793000000000 · 剩余租期 24500 ms")
    expect(section?.textContent).toContain("主节点标识 dispatcher-live-1 · fencing token 9")
    expect(section?.textContent).toContain("租约到期 1793000024500")
    expect(requested).toContain("/api/v1/agent-channels/CHN-GOV")
    expect(storageSet).not.toHaveBeenCalled()
  })
})
