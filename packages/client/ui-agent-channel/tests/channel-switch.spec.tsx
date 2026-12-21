// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChannelPanel, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"
import { CSRF_COOKIE } from "../src/client/channel-auth.ts"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const policy = (leaseMs: number, maxAttempts: number): string => JSON.stringify({
  leaseMs, maxAttempts, retryBaseMs: 30_000, retryCapMs: 3_600_000,
  webhookFailureThreshold: 1, webhookReplayCooldownMs: 60_000, webhookMaxReplays: 3,
  webhookProbeIntervalMs: 0, webhookProbeMaxIntervalMs: 3_600_000, webhookProbeJitterPercent: 20,
})
const detailA = {
  channel: { id: "CHN-A", name: "Alpha", policyJson: policy(111_111, 2) },
  participants: [{ memberId: "USR-A", role: "owner" }], handoffs: [{ id: "DSP-A", status: "queued", attemptCount: 1 }],
  usage: [], webhooks: [], webhookDeliveries: [], approvals: [], cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
}
const detailB = {
  channel: { id: "CHN-B", name: "Beta", policyJson: policy(222_222, 4) },
  participants: [{ memberId: "USR-B", role: "owner" }], handoffs: [{ id: "DSP-B", status: "queued", attemptCount: 2 }],
  usage: [], webhooks: [], webhookDeliveries: [], approvals: [], cursor: { lastReadSeq: 2, lastAckedSeq: 2 },
}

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
  container.remove(); delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
  document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/`
  vi.restoreAllMocks()
})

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

describe("channel switching isolates detail, drafts and writes", () => {
  it("never renders A's detail while B is loading and submits B's own policy once B detail arrives", async () => {
    const actions: { action: string; args: Record<string, unknown> }[] = []
    let releaseB: (() => void) | undefined
    const gate = new Promise<void>(resolve => { releaseB = resolve })
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg)); const init = initArg ?? {}
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-A", name: "Alpha" }, { id: "CHN-B", name: "Beta" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-A") return json({ ok: true, result: detailA })
      if (url.pathname === "/api/v1/agent-channels/CHN-A/messages") return json({ ok: true, result: { messages: [{ id: "MSG-A", seq: 1, kind: "message", senderId: "USR-A", bodyMd: "A-only-message" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-B") { await gate; return json({ ok: true, result: detailB }) }
      if (url.pathname === "/api/v1/agent-channels/CHN-B/messages") return json({ ok: true, result: { messages: [{ id: "MSG-B", seq: 2, kind: "message", senderId: "USR-B", bodyMd: "B-only-message" }] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        const { action, ...args } = rpc.params.arguments
        actions.push({ action, args })
        if (action === "updatePolicy") return rpcOk({ id: args["channelId"], policyJson: JSON.stringify(args["policy"]) })
        return rpcOk({ ok: true })
      }
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await act(async () => { typeInto(input("Matter PAT"), "memory-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-A · Alpha") })
    await act(async () => { button("CHN-A · Alpha").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("A-only-message")
      expect(input("策略租约毫秒").value).toBe("111111")
      expect(input("Handoff").value).toBe("DSP-A")
    })
    await act(async () => { typeInto(textarea("消息正文"), "draft on A") })

    await act(async () => { button("CHN-B · Beta").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    // B detail is still in flight: none of A's detail, editor, messages or drafts may remain visible.
    expect(container.querySelector('[data-channel-detail-pending="loading"]')).not.toBeNull()
    expect(container.querySelector("[data-channel-policy-editor]")).toBeNull()
    expect(container.querySelector("[data-webhook-management]")).toBeNull()
    expect(container.querySelector("[data-channel-usage-ledger]")).toBeNull()
    expect(container.textContent).not.toContain("A-only-message")
    expect(container.textContent).not.toContain("USR-A")
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(container.querySelector("[data-channel-policy-editor]")).toBeNull()
    expect(container.textContent).not.toContain("111111")
    expect(actions).toHaveLength(0)

    releaseB?.()
    await until(() => {
      expect(container.textContent).toContain("B-only-message")
      expect(input("策略租约毫秒").value).toBe("222222")
      expect(input("Handoff").value).toBe("DSP-B")
      expect(textarea("消息正文").value).toBe("")
    })
    await act(async () => { button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(actions.some(item => item.action === "updatePolicy")).toBe(true) })
    const updates = actions.filter(item => item.action === "updatePolicy")
    expect(updates).toHaveLength(1)
    expect(updates[0]!.args["channelId"]).toBe("CHN-B")
    expect((updates[0]!.args["policy"] as { leaseMs: number }).leaseMs).toBe(222_222)
    expect((updates[0]!.args["policy"] as { maxAttempts: number }).maxAttempts).toBe(4)
  })

  it("keeps A's detail hidden when B's detail fails and offers no editor for the wrong channel", async () => {
    const actions: { action: string }[] = []
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg)); const init = initArg ?? {}
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-A", name: "Alpha" }, { id: "CHN-B", name: "Beta" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-A") return json({ ok: true, result: detailA })
      if (url.pathname === "/api/v1/agent-channels/CHN-A/messages") return json({ ok: true, result: { messages: [{ id: "MSG-A", seq: 1, kind: "message", senderId: "USR-A", bodyMd: "A-only-message" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-B") return json({ ok: false, error: { message: "detail unavailable" } }, 503)
      if (url.pathname === "/api/v1/agent-channels/CHN-B/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } } }
        actions.push({ action: rpc.params.arguments.action })
        return rpcOk({ ok: true })
      }
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await act(async () => { typeInto(input("Matter PAT"), "memory-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-A · Alpha") })
    await act(async () => { button("CHN-A · Alpha").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("策略租约毫秒").value).toBe("111111") })
    await act(async () => { button("CHN-B · Beta").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector('[data-channel-detail-pending="error"]')).not.toBeNull()
      expect(container.textContent).toContain("detail unavailable")
    })
    expect(container.querySelector("[data-channel-policy-editor]")).toBeNull()
    expect(container.querySelector("[data-channel-usage-ledger]")).toBeNull()
    expect(container.textContent).not.toContain("A-only-message")
    expect(container.textContent).not.toContain("USR-A")
    expect([...container.querySelectorAll("button")].some(item => item.textContent?.trim() === "更新频道策略")).toBe(false)
    expect(actions).toHaveLength(0)
    // Returning to A re-reads its authoritative detail rather than reviving cached state.
    await act(async () => { button("CHN-A · Alpha").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("策略租约毫秒").value).toBe("111111"); expect(container.textContent).toContain("A-only-message") })
  })

  it("clears a failed approval error on channel switch so it cannot surface on another channel", async () => {
    const actions: string[] = []
    const approval = { id: "APR-A", handoffId: "DSP-A", leaseVersion: 1, status: "pending", createdAt: 1, expiresAt: Date.now() + 600_000, toolTitle: "Tool A" }
    const withApproval = { ...detailA, approvals: [approval] }
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg)); const init = initArg ?? {}
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-A", name: "Alpha" }, { id: "CHN-B", name: "Beta" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-A") return json({ ok: true, result: withApproval })
      if (url.pathname === "/api/v1/agent-channels/CHN-A/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-B") return json({ ok: true, result: detailB })
      if (url.pathname === "/api/v1/agent-channels/CHN-B/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        actions.push(rpc.params.arguments.action)
        return json({ jsonrpc: "2.0", id: 1, error: { code: "approval/lease-lost", message: "approval lease lost" } })
      }
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await act(async () => { typeInto(input("Matter PAT"), "memory-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-A · Alpha") })
    await act(async () => { button("CHN-A · Alpha").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(button("拒绝审批 APR-A").disabled).toBe(false) })
    await act(async () => { button("拒绝审批 APR-A").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector('[data-approval-error="APR-A"]')?.textContent).toContain("approval lease lost") })
    expect(actions).toEqual(["decideApproval"])

    await act(async () => { button("CHN-B · Beta").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("策略租约毫秒").value).toBe("222222") })
    expect(container.querySelector("[data-approval-error]")).toBeNull()
    expect(container.querySelector("[data-runtime-approval-dialog]")).toBeNull()
    await act(async () => { button("CHN-A · Alpha").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(button("拒绝审批 APR-A").disabled).toBe(false) })
    expect(container.querySelector("[data-approval-error]")).toBeNull()
  })
})

describe("drafts and identifiers reset on logout, mode switch and auth changes", () => {
  it("clears body, handoff and email on signOut and switchMode, and never reuses a handoff across accounts", async () => {
    delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
    let sessionValid = false
    let csrf = ""
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg), window.location.origin); const init = initArg ?? {}
      if (url.pathname === "/matter/auth/me") return sessionValid ? json({ userId: "USR-1", workspaceId: "WS-1", role: "owner" }) : json({ error: "unauthorized" }, 401)
      if (url.pathname === "/matter/auth/oidc/status") return json({ error: "not_found" }, 404)
      if (url.pathname === "/matter/auth/login") {
        sessionValid = true; csrf = "csrf-after-login"; document.cookie = `${CSRF_COOKIE}=${csrf}; path=/`
        return json({ ok: true })
      }
      if (url.pathname === "/matter/auth/logout") {
        if (new Headers(init.headers).get("x-matter-csrf") !== csrf) return json({ error: "csrf" }, 403)
        sessionValid = false; document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/`
        return json({ ok: true })
      }
      if (!sessionValid) return json({ ok: false, error: { message: "cookie session required" } }, 401)
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Session Channel" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "Session Channel", policyJson: "{}" }, participants: [{ memberId: "USR-1", role: "owner" }],
        handoffs: [{ id: "DSP-S", status: "queued", attemptCount: 1 }], usage: [], webhooks: [], webhookDeliveries: [], approvals: [],
        cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") return rpcOk({ ok: true })
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await until(() => { expect(input("Matter 邮箱")).toBeTruthy() })
    await act(async () => {
      typeInto(input("Matter 邮箱"), "owner@example.com"); typeInto(input("Matter 密码"), "login-secret"); button("登录 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Session Channel") })
    await act(async () => { button("CHN-1 · Session Channel").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("Handoff").value).toBe("DSP-S") })
    await act(async () => { typeInto(textarea("消息正文"), "account A draft"); typeInto(input("Handoff"), "DSP-MANUAL-A") })

    await act(async () => { button("退出 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("已退出 Matter 会话")
      expect(input("Matter 邮箱").value).toBe("")
      expect(container.querySelector("textarea")).toBeNull()
    })

    await act(async () => {
      typeInto(input("Matter 邮箱"), "owner@example.com"); typeInto(input("Matter 密码"), "login-secret"); button("登录 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Session Channel") })
    // Selected channel, detail and composer stay gone until the member explicitly reopens a channel.
    expect(container.querySelector("textarea")).toBeNull()
    expect(container.querySelector('input[aria-label="Handoff"]')).toBeNull()
    await act(async () => { button("CHN-1 · Session Channel").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("Handoff").value).toBe("DSP-S"); expect(textarea("消息正文").value).toBe("") })

    // Switching authentication mode also drops the draft, the handoff id and the typed email.
    await act(async () => { typeInto(textarea("消息正文"), "account B draft"); typeInto(input("Handoff"), "DSP-MANUAL-B") })
    sessionValid = false
    await act(async () => { button("PAT（暂存）").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("Matter PAT")).toBeTruthy() })
    expect(container.querySelector("textarea")).toBeNull()
    await act(async () => { button("Matter 账号登录").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(input("Matter 邮箱")).toBeTruthy(); expect(input("Matter 邮箱").value).toBe("") })
    await act(async () => {
      typeInto(input("Matter 邮箱"), "owner@example.com"); typeInto(input("Matter 密码"), "login-secret"); button("登录 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Session Channel") })
    await act(async () => { button("CHN-1 · Session Channel").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(textarea("消息正文").value).toBe(""); expect(input("Handoff").value).toBe("DSP-S") })
  })
})
