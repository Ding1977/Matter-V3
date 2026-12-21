// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { ChannelPanel, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"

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
async function until(assertion: () => void, timeoutMs = 1800): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) { if (Date.now() - start > timeoutMs) throw error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
  }
}
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === text)
  if (!(found instanceof HTMLButtonElement)) throw new Error(`missing button ${text}; got ${[...container.querySelectorAll("button")].map(item => item.textContent).join(" | ")}`)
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

describe("native human runtime approval inbox", () => {
  it("shows pending/decided approval metadata, sends explicit deny and allow-once owner MCP decisions, refreshes GET truth, and keeps backend errors local", async () => {
    const expiry = {
      first: Date.now() + 600_000, second: Date.now() + 600_001, third: Date.now() + 600_002,
      denied: Date.now() - 10_000, expired: Date.now() - 20_000,
    }
    let approvals: any[] = [
      { id: "APR-1", workspaceId: "WS-1", channelId: "CHN-1", handoffId: "DSP-1", leaseVersion: 1, clientRequestId: "acp-1", toolCallId: "call-1", toolKind: "file", toolTitle: "写入受保护文件 A", status: "pending", createdAt: 100, expiresAt: expiry.first },
      { id: "APR-2", workspaceId: "WS-1", channelId: "CHN-1", handoffId: "DSP-1", leaseVersion: 1, clientRequestId: "acp-2", toolKind: "shell", toolTitle: "执行受保护命令 B", status: "pending", createdAt: 101, expiresAt: expiry.second },
      { id: "APR-3", workspaceId: "WS-1", channelId: "CHN-1", handoffId: "DSP-2", leaseVersion: 2, clientRequestId: "acp-3", toolCallId: "call-3", toolTitle: "即将过期的操作 C", status: "pending", createdAt: 102, expiresAt: expiry.third },
      { id: "APR-4", workspaceId: "WS-1", channelId: "CHN-1", handoffId: "DSP-0", leaseVersion: 1, clientRequestId: "acp-old", toolTitle: "历史操作", status: "denied", createdAt: 50, expiresAt: expiry.denied, decidedAt: 60, decidedBy: "USR-1" },
      { id: "APR-5", workspaceId: "WS-1", channelId: "CHN-1", handoffId: "DSP-0", leaseVersion: 1, clientRequestId: "acp-expired", status: "expired", createdAt: 40, expiresAt: expiry.expired, decidedAt: 120040 },
    ]
    const actions: { readonly action: string; readonly args: Record<string, unknown> }[] = []
    const writes: { readonly path: string; readonly method: string; readonly init?: RequestInit }[] = []
    let detailReads = 0
    let holdFirstDecision = false
    let releaseFirstDecision: (() => void) | undefined
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg)); const init = initArg ?? {}, method = init.method ?? "GET"
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Human Runtime Approval" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") {
        detailReads += 1
        return json({ ok: true, result: {
          channel: { id: "CHN-1", name: "Human Runtime Approval", policyJson: "{}" },
          participants: [{ memberId: "USR-1", role: "owner" }, { memberId: "USR-2", role: "worker" }],
          handoffs: [{ id: "DSP-1", status: "leased", attemptCount: 1 }, { id: "DSP-2", status: "leased", attemptCount: 2 }],
          usage: [], webhooks: [], webhookDeliveries: [], webhookAlerts: [], approvals: approvals.map(item => ({ ...item })),
          cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
        } })
      }
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        const { action, ...args } = rpc.params.arguments; actions.push({ action, args }); writes.push({ path: url.pathname, method, init })
        if (action !== "decideApproval") throw new Error(`unexpected action ${action}`)
        if (holdFirstDecision && args["approvalId"] === "APR-1") await new Promise<void>(resolve => { releaseFirstDecision = resolve })
        if (args["approvalId"] === "APR-3") return json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "runtime approval APR-3 expired before a human decision" }] } })
        const target = approvals.find(item => item.id === args["approvalId"])
        if (target === undefined || target.status !== "pending") throw new Error("unexpected approval target")
        const status = args["decision"] === "deny" ? "denied" : args["decision"] === "approve" ? "approved" : "bad"
        target.status = status; target.decidedAt = 200; target.decidedBy = "USR-1"
        return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ ...target }) }] } })
      }
      throw new Error(`unexpected ${method} ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await act(async () => { typeInto(input("Matter PAT"), "memory-owner-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Human Runtime Approval") })
    await act(async () => { button("CHN-1 · Human Runtime Approval").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector("[data-runtime-approvals]")?.getAttribute("aria-label")).toBe("运行时权限审批记录")
      expect(container.querySelectorAll("[data-runtime-approval]")).toHaveLength(5)
      expect(container.querySelector('[data-runtime-approval="APR-1"]')?.textContent).toContain(`APR-1 · DSP-1 租约 v1 · 写入受保护文件 A（file） · 待审批（弹窗中） · 到期 ${String(expiry.first)}`)
      expect(container.querySelector('[data-runtime-approval="APR-2"]')?.textContent).toContain("APR-2 · DSP-1 租约 v1 · 执行受保护命令 B（shell） · 待审批（弹窗中）")
      expect(container.querySelector('[data-runtime-approval="APR-4"]')?.textContent).toContain("历史操作 · 已拒绝 · USR-1 @ 60")
      expect(container.querySelector('[data-runtime-approval="APR-5"]')?.textContent).toContain(`已过期 @ 120040 · 到期 ${String(expiry.expired)}`)
      const dialog = container.querySelector('dialog[role="alertdialog"][open]')
      expect(dialog?.getAttribute("aria-modal")).toBe("true")
      expect(dialog?.getAttribute("data-runtime-approval-dialog")).toBe("APR-1")
      expect(dialog?.textContent).toContain("运行时权限请求 · APR-1")
      expect(dialog?.textContent).toContain("写入受保护文件 A · file")
      expect(dialog?.textContent).toContain(`DSP-1 租约 v1 · 到期 ${String(expiry.first)}`)
      expect(dialog?.textContent).toContain("仅频道所有者可决定。默认焦点在拒绝")
      expect(dialog?.querySelector("[data-approval-deny]")?.getAttribute("data-approval-deny")).toBe("APR-1")
      expect(dialog?.querySelector("[data-approval-allow-once]")?.getAttribute("data-approval-allow-once")).toBe("APR-1")
      expect(document.activeElement).toBe(dialog?.querySelector("[data-approval-deny]"))
    })
    const initialDialog = container.querySelector("dialog")!
    expect(container.querySelectorAll("[data-approval-deny]")).toHaveLength(1)
    expect(container.querySelectorAll("[data-approval-allow-once]")).toHaveLength(1)
    expect(container.querySelector('[data-runtime-approval="APR-1"] [data-approval-deny]')).toBeNull()
    expect(container.querySelector('[data-runtime-approval="APR-4"] [data-approval-allow-once]')).toBeNull()
    expect(container.querySelector('[data-runtime-approval="APR-5"] [data-approval-deny]')).toBeNull()
    expect(container.textContent).toContain("拒绝始终 fail-closed")
    expect(container.textContent).not.toContain("acp-1")
    expect(container.textContent).not.toContain("写入受保护文件 B")
    const escapeAttempt = new Event("cancel", { cancelable: true })
    await act(async () => { initialDialog.dispatchEvent(escapeAttempt) })
    expect(escapeAttempt.defaultPrevented).toBe(true)
    expect(container.querySelector('dialog[role="alertdialog"][open]')?.getAttribute("data-runtime-approval-dialog")).toBe("APR-1")
    expect(actions).toHaveLength(0)

    // While the owner's decision is in flight every prompt action is disabled and labelled; no optimistic allow/deny is shown.
    holdFirstDecision = true
    const readsBeforeDeny = detailReads
    await act(async () => { button("拒绝审批 APR-1").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(button("正在拒绝…").disabled).toBe(true) })
    expect(button("允许一次 APR-1").disabled).toBe(true)
    expect(initialDialog.textContent).toContain("运行时权限请求 · APR-1")
    expect(approvals.find(item => item.id === "APR-1")?.status).toBe("pending")
    holdFirstDecision = false
    await act(async () => { releaseFirstDecision?.(); await Promise.resolve() })
    await until(() => {
      expect(actions).toContainEqual({ action: "decideApproval", args: { channelId: "CHN-1", approvalId: "APR-1", decision: "deny" } })
      expect(container.querySelector('[data-runtime-approval="APR-1"]')?.getAttribute("data-approval-status")).toBe("denied")
      expect(container.querySelector('[data-runtime-approval="APR-1"]')?.textContent).toContain("已拒绝 · USR-1 @ 200")
      expect(detailReads).toBeGreaterThan(readsBeforeDeny)
      // The next pending prompt takes over the same modal; history never exposes a duplicate decision button.
      expect(container.querySelector('dialog[role="alertdialog"][open]')?.getAttribute("data-runtime-approval-dialog")).toBe("APR-2")
      expect(container.querySelector('dialog[role="alertdialog"][open]')?.textContent).toContain("执行受保护命令 B · shell")
    })
    expect(container.querySelectorAll("[data-approval-deny]")).toHaveLength(1)
    expect(container.querySelectorAll("[data-approval-allow-once]")).toHaveLength(1)
    expect(approvals.find(item => item.id === "APR-1")?.status).toBe("denied")
    // The other pending prompt remains independently actionable; an explicit approve means allow-once only.
    const readsBeforeAllow = detailReads
    await act(async () => { button("允许一次 APR-2").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions).toContainEqual({ action: "decideApproval", args: { channelId: "CHN-1", approvalId: "APR-2", decision: "approve" } })
      expect(container.querySelector('[data-runtime-approval="APR-2"]')?.getAttribute("data-approval-status")).toBe("approved")
      expect(container.querySelector('[data-runtime-approval="APR-2"]')?.textContent).toContain("已允许一次 · USR-1 @ 200")
      expect(detailReads).toBeGreaterThan(readsBeforeAllow)
      expect(container.querySelector('dialog[role="alertdialog"][open]')?.getAttribute("data-runtime-approval-dialog")).toBe("APR-3")
    })
    // Backend refusal (for example lazy expiry race) refreshes authoritative GET truth, is shown in existing status, and keeps the pending prompt fail-closed.
    const readsBeforeFailure = detailReads
    await act(async () => { button("拒绝审批 APR-3").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions).toContainEqual({ action: "decideApproval", args: { channelId: "CHN-1", approvalId: "APR-3", decision: "deny" } })
      expect(container.querySelector('[data-runtime-approval-dialog="APR-3"] [data-approval-error="APR-3"]')?.textContent).toContain("runtime approval APR-3 expired before a human decision")
      expect(detailReads).toBeGreaterThan(readsBeforeFailure)
      expect(container.querySelector('[data-runtime-approval="APR-3"]')?.getAttribute("data-approval-status")).toBe("pending")
      expect(container.querySelector('dialog[role="alertdialog"][open]')?.getAttribute("data-runtime-approval-dialog")).toBe("APR-3")
      expect(button("拒绝审批 APR-3").disabled).toBe(false)
    })
    expect(approvals.find(item => item.id === "APR-3")?.status).toBe("pending")
    expect(button("允许一次 APR-3").disabled).toBe(false)
    expect(actions).toHaveLength(3)
    expect(writes.every(call => new Headers(call.init?.headers).get("authorization") === "Bearer memory-owner-pat")).toBe(true)
    expect(writes.every(call => new Headers(call.init?.headers).get("content-type") === "application/json")).toBe(true)
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})
