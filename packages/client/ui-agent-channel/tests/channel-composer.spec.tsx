// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChannelPanel, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
function textarea(label: string): HTMLTextAreaElement {
  const found = container.querySelector(`textarea[aria-label=${JSON.stringify(label)}]`)
  if (!(found instanceof HTMLTextAreaElement)) throw new Error(`missing textarea ${label}`)
  return found
}
function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
}

interface Action { readonly action: string; readonly args: Record<string, unknown> }

async function mountPanel(options: { readonly fail: (action: string) => boolean; readonly actions: Action[] }): Promise<void> {
  const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
    const url = new URL(String(inputArg)); const init = initArg ?? {}
    if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Composer" }] } })
    if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
      channel: { id: "CHN-1", name: "Composer", policyJson: "{}" }, participants: [{ memberId: "USR-1", role: "owner" }],
      handoffs: [{ id: "DSP-1", status: "queued", attemptCount: 1 }], usage: [], webhooks: [], webhookDeliveries: [], approvals: [],
      cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
    } })
    if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
    if (url.pathname === "/mcp") {
      const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
      const { action, ...args } = rpc.params.arguments
      options.actions.push({ action, args })
      if (options.fail(action)) return json({ jsonrpc: "2.0", id: 1, error: { code: "write/failed", message: "temporary write failure" } })
      return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] } })
    }
    throw new Error(`unexpected ${url.pathname}`)
  })
  vi.stubGlobal("fetch", fetchImpl)
  await act(async () => { root.render(createElement(ChannelPanel)) })
  await act(async () => { typeInto(input("Matter PAT"), "memory-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await until(() => { expect(container.textContent).toContain("CHN-1 · Composer") })
  await act(async () => { button("CHN-1 · Composer").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await until(() => { expect(textarea("消息正文")).toBeTruthy(); expect(input("Handoff").value).toBe("DSP-1") })
}

describe("channel composer draft and request identity", () => {
  it("keeps the draft when sending fails and clears it only after a successful send", async () => {
    const actions: Action[] = []
    let failPost = true
    await mountPanel({ actions, fail: action => action === "post" && failPost })
    await act(async () => { typeInto(textarea("消息正文"), "draft survives failure") })
    await act(async () => { button("发送").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions).toHaveLength(1)
      expect(container.textContent).toContain("temporary write failure")
    })
    expect(textarea("消息正文").value).toBe("draft survives failure")
    expect(actions[0]).toMatchObject({ action: "post", args: { channelId: "CHN-1", bodyMd: "draft survives failure" } })
    const failedId = actions[0]!.args["requestId"] as string

    failPost = false
    await act(async () => { button("发送").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(actions).toHaveLength(2)
      expect(textarea("消息正文").value).toBe("")
    })
    // The same unacknowledged intent reuses its id, so a retried network failure cannot create a second message.
    expect(actions[1]!.args["requestId"]).toBe(failedId)
    expect(actions[1]).toMatchObject({ args: { channelId: "CHN-1", bodyMd: "draft survives failure" } })
  })

  it("uses collision-resistant per-intent ids even with a frozen clock, and cancel/retry never clear the draft", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000)
    const actions: Action[] = []
    let failCancel = true
    await mountPanel({ actions, fail: action => action === "cancel" && failCancel })
    await act(async () => { typeInto(textarea("消息正文"), "keep this draft") })
    await act(async () => { button("取消").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(actions).toHaveLength(1) })
    expect(textarea("消息正文").value).toBe("keep this draft")
    expect(input("Handoff").value).toBe("DSP-1")
    const firstCancelId = actions[0]!.args["requestId"] as string
    expect(firstCancelId).toMatch(/^cancel-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(firstCancelId).not.toBe("cancel-1700000000000")

    failCancel = false
    await act(async () => { button("取消").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(actions).toHaveLength(2) })
    expect(actions[1]!.args["requestId"]).toBe(firstCancelId)

    await act(async () => { button("重试失败/死信").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(actions).toHaveLength(3) })
    expect(textarea("消息正文").value).toBe("keep this draft")
    const retryId = actions[2]!.args["requestId"] as string
    expect(retryId).toMatch(/^retry-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(retryId).not.toBe(firstCancelId)

    await act(async () => { button("发送").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(actions).toHaveLength(4); expect(textarea("消息正文").value).toBe("") })
    const sendId = actions[3]!.args["requestId"] as string
    expect(sendId).toMatch(/^native-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(new Set([firstCancelId, retryId, sendId]).size).toBe(3)
  })
})
