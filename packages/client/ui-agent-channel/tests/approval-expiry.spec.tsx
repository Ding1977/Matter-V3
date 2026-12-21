// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChannelPanel, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const rpcOk = (result: unknown): Response => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(result) }] } })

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

async function until(assertion: () => void, timeoutMs = 2500): Promise<void> {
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

async function openChannelWithApproval(approvals: any[], onMcp: (action: string, args: Record<string, unknown>) => Response, onDetail?: () => Promise<void>, overrideDetail?: () => Response | undefined): Promise<void> {
  vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
    const url = new URL(String(inputArg)); const init = initArg ?? {}
    if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Approvals" }] } })
    if (url.pathname === "/api/v1/agent-channels/CHN-1") {
      if (onDetail !== undefined) await onDetail()
      const overridden = overrideDetail?.()
      if (overridden !== undefined) return overridden
      return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "Approvals", policyJson: "{}" }, participants: [{ memberId: "USR-1", role: "owner" }],
        handoffs: [{ id: "DSP-1", status: "leased", attemptCount: 1 }], usage: [], webhooks: [], webhookDeliveries: [],
        approvals: approvals.map(item => ({ ...item })), cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
    }
    if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
    if (url.pathname === "/mcp") {
      const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
      const { action, ...args } = rpc.params.arguments
      return onMcp(action, args)
    }
    throw new Error(`unexpected ${url.pathname}`)
  }))
  await act(async () => { root.render(createElement(ChannelPanel)) })
  await act(async () => { typeInto(input("Matter PAT"), "memory-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await until(() => { expect(container.textContent).toContain("CHN-1 · Approvals") })
  await act(async () => { button("CHN-1 · Approvals").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

describe("runtime approval local expiry and busy ownership", () => {
  it("disables both decisions once the local TTL lapses and never submits a late click", async () => {
    const expiresAt = Date.now() + 350
    let calls = 0
    const approvals = [{ id: "APR-T", handoffId: "DSP-1", leaseVersion: 1, status: "pending", createdAt: Date.now(), expiresAt, toolTitle: "Expiring tool" }]
    await openChannelWithApproval(approvals, () => { calls += 1; return rpcOk({ ok: true }) })
    await until(() => {
      expect(container.querySelector('[data-runtime-approval-dialog="APR-T"]')).not.toBeNull()
      expect(button("拒绝审批 APR-T").disabled).toBe(false)
      expect(button("允许一次 APR-T").disabled).toBe(false)
    })
    await until(() => {
      expect(container.querySelector('[data-approval-expired="APR-T"]')?.textContent).toContain("审批已到期")
      expect(button("拒绝审批 APR-T").disabled).toBe(true)
      expect(button("允许一次 APR-T").disabled).toBe(true)
    })
    await act(async () => {
      button("拒绝审批 APR-T").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      button("允许一次 APR-T").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(calls).toBe(0)
  })

  it("keeps the decision busy after the MCP success response until refreshed detail settles", async () => {
    let calls = 0
    let holdNextDetail = false
    let released = false
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const approvals = [{ id: "APR-B", handoffId: "DSP-1", leaseVersion: 1, status: "pending", createdAt: 1, expiresAt: Date.now() + 600_000, toolTitle: "Busy tool" }]
    await openChannelWithApproval(approvals, (action, args) => {
      calls += 1
      expect(action).toBe("decideApproval")
      expect(args["decision"]).toBe("approve")
      const target = approvals[0]!
      target.status = "approved"
      // Cast keeps the fixture shape mutable for the refreshed authoritative detail.
      ;(target as any).decidedAt = 200; ;(target as any).decidedBy = "USR-1"
      holdNextDetail = true
      return rpcOk(target)
    }, async () => {
      if (holdNextDetail && !released) { await gate; released = true; holdNextDetail = false }
    })
    await until(() => { expect(button("允许一次 APR-B").disabled).toBe(false) })
    await act(async () => { button("允许一次 APR-B").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls).toBe(1)
      expect(container.querySelector('[data-runtime-approval-dialog="APR-B"]')).not.toBeNull()
      expect(button("正在允许一次…").disabled).toBe(true)
      expect(button("拒绝审批 APR-B").disabled).toBe(true)
    })
    // A double-click on the stale row must not reach MCP while the post-decision refresh is still pending.
    await act(async () => {
      button("正在允许一次…").dispatchEvent(new MouseEvent("click", { bubbles: true }))
      button("拒绝审批 APR-B").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(calls).toBe(1)
    release?.()
    await until(() => {
      expect(container.querySelector('[data-runtime-approval="APR-B"]')?.getAttribute("data-approval-status")).toBe("approved")
      expect(container.querySelector("[data-runtime-approval-dialog]")).toBeNull()
    })
    expect(calls).toBe(1)
  })

  it("recovers the buttons when the post-decision detail refresh fails with 503", async () => {
    let calls = 0
    let detailReads = 0
    let failRefresh = true
    const approvals = [{ id: "APR-F", handoffId: "DSP-1", leaseVersion: 1, status: "pending", createdAt: 1, expiresAt: Date.now() + 600_000, toolTitle: "Refresh failure tool" }]
    await openChannelWithApproval(approvals, (action, args) => {
      calls += 1
      expect(action).toBe("decideApproval")
      const target = approvals[0]!
      target.status = args["decision"] === "deny" ? "denied" : "approved"
      ;(target as any).decidedAt = 200; ;(target as any).decidedBy = "USR-1"
      return rpcOk(target)
    }, undefined, () => {
      detailReads += 1
      if (detailReads > 1 && failRefresh) return json({ ok: false, error: { message: "detail refresh unavailable" } }, 503)
      return undefined
    })
    await until(() => { expect(button("允许一次 APR-F").disabled).toBe(false) })
    await act(async () => { button("允许一次 APR-F").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls).toBe(1)
      expect(detailReads).toBeGreaterThan(1)
      expect(container.textContent).toContain("detail refresh unavailable")
      // The old pending row is still on screen after the failed GET, but both buttons must become operable again.
      expect(container.querySelector('[data-runtime-approval-dialog="APR-F"]')).not.toBeNull()
      expect(button("拒绝审批 APR-F").disabled).toBe(false)
      expect(button("允许一次 APR-F").disabled).toBe(false)
    })
    failRefresh = false
    await act(async () => { button("允许一次 APR-F").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls).toBe(2)
      expect(container.querySelector('[data-runtime-approval="APR-F"]')?.getAttribute("data-approval-status")).toBe("approved")
      expect(container.querySelector("[data-runtime-approval-dialog]")).toBeNull()
    })
  })

  it("recovers when the post-decision refresh succeeds but still returns the same pending approval", async () => {
    let calls = 0
    const approvals = [{ id: "APR-S", handoffId: "DSP-1", leaseVersion: 1, status: "pending", createdAt: 1, expiresAt: Date.now() + 600_000, toolTitle: "Stale pending tool" }]
    await openChannelWithApproval(approvals, (action) => {
      calls += 1
      expect(action).toBe("decideApproval")
      // The refreshed GET keeps returning the same pending snapshot; the UI must not stay disabled forever.
      return rpcOk({ ...approvals[0] })
    })
    await until(() => { expect(button("允许一次 APR-S").disabled).toBe(false) })
    await act(async () => { button("允许一次 APR-S").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls).toBe(1)
      expect(button("拒绝审批 APR-S").disabled).toBe(false)
      expect(button("允许一次 APR-S").disabled).toBe(false)
    })
    await act(async () => { button("拒绝审批 APR-S").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(calls).toBe(2) })
  })
})
