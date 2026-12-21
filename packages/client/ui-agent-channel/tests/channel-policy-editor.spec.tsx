// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { RUNTIME_CONFIG_GLOBAL, ChannelPanel } from "../src/client/ChannelPanel.tsx"
import { ChannelPolicyEditor, MAX_CHANNEL_REQUEST_WINDOWS, channelPolicyFormFromJson, channelPolicyPatchFromForm, channelRequestWindowsFromJson, type ChannelPolicyFormState, type ChannelPolicyPatch, type ChannelRequestWindowRuleDraft } from "../src/client/ChannelPolicyEditor.tsx"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
async function until(assertion: () => void, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) { if (Date.now() - start > timeoutMs) throw error; await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
  }
}
function button(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === text)
  if (!(match instanceof HTMLButtonElement)) throw new Error(`missing button ${text}; got ${[...container.querySelectorAll("button")].map(item => item.textContent).join(" | ")}`)
  return match
}
function input(label: string): HTMLInputElement {
  const match = container.querySelector(`[aria-label=${JSON.stringify(label)}]`)
  if (!(match instanceof HTMLInputElement)) throw new Error(`missing input ${label}`)
  return match
}
function typeInto(element: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
}

const PERSISTED_POLICY = {
  leaseMs: 123_456, maxAttempts: 5, retryBaseMs: 12_345, retryCapMs: 654_321,
  maxRequestsPerWindow: 7, requestWindowMs: 60_000, maxRequestDepth: 9, maxTokensPerChain: 88_000, maxToolCallsPerChain: 11, maxCostMicrosPerChain: 5_000,
  webhookFailureThreshold: 4, webhookReplayCooldownMs: 1_500, webhookMaxReplays: 2, webhookProbeIntervalMs: 2_500, webhookProbeMaxIntervalMs: 40_000, webhookProbeJitterPercent: 35,
} as const

describe("complete native channel runtime policy editor", () => {
  it("projects all lease/retry/budget/webhook fields and builds explicit defaults, nullable clears, and bounded integer validation", () => {
    const form = channelPolicyFormFromJson(JSON.stringify(PERSISTED_POLICY))
    expect(form).toEqual(Object.fromEntries(Object.entries(PERSISTED_POLICY).map(([key, value]) => [key, String(value)])))
    expect(channelPolicyPatchFromForm(JSON.stringify(PERSISTED_POLICY), form)).toEqual(PERSISTED_POLICY)
    // Backend defaults for an empty policy, and absent optional budgets stay omitted rather than being cleared/created.
    const defaults = channelPolicyFormFromJson("{}")
    expect(defaults).toMatchObject({ leaseMs: "600000", maxAttempts: "3", retryBaseMs: "30000", retryCapMs: "3600000", maxRequestsPerWindow: "", requestWindowMs: "", maxRequestDepth: "", maxTokensPerChain: "", maxToolCallsPerChain: "", maxCostMicrosPerChain: "", webhookFailureThreshold: "1", webhookReplayCooldownMs: "60000", webhookMaxReplays: "3", webhookProbeIntervalMs: "0", webhookProbeMaxIntervalMs: "3600000", webhookProbeJitterPercent: "20" })
    expect(channelPolicyPatchFromForm("{}", defaults)).toEqual({ leaseMs: 600_000, maxAttempts: 3, retryBaseMs: 30_000, retryCapMs: 3_600_000, webhookFailureThreshold: 1, webhookReplayCooldownMs: 60_000, webhookMaxReplays: 3, webhookProbeIntervalMs: 0, webhookProbeMaxIntervalMs: 3_600_000, webhookProbeJitterPercent: 20 })
    // A >1h base with no explicit max dynamically projects its cap to max(base, one hour).
    const longBase = channelPolicyFormFromJson(JSON.stringify({ webhookProbeIntervalMs: 7_200_000 }))
    expect(longBase.webhookProbeMaxIntervalMs).toBe("7200000")
    expect(channelPolicyPatchFromForm(JSON.stringify({ webhookProbeIntervalMs: 7_200_000 }), longBase).webhookProbeMaxIntervalMs).toBe(7_200_000)
    // Blank persisted optionals become explicit null clears; newly typed values are positive integers; absent ones remain omitted.
    const clearedForm: ChannelPolicyFormState = { ...form, maxRequestsPerWindow: "", requestWindowMs: "", maxRequestDepth: "", maxTokensPerChain: "  ", maxToolCallsPerChain: "", maxCostMicrosPerChain: "", webhookProbeJitterPercent: "" }
    expect(channelPolicyPatchFromForm(JSON.stringify(PERSISTED_POLICY), clearedForm)).toEqual({
      leaseMs: 123_456, maxAttempts: 5, retryBaseMs: 12_345, retryCapMs: 654_321,
      maxRequestsPerWindow: null, requestWindowMs: null, maxRequestDepth: null, maxTokensPerChain: null, maxToolCallsPerChain: null, maxCostMicrosPerChain: null,
      webhookFailureThreshold: 4, webhookReplayCooldownMs: 1_500, webhookMaxReplays: 2, webhookProbeIntervalMs: 2_500, webhookProbeMaxIntervalMs: 40_000, webhookProbeJitterPercent: 20,
    })
    const partialOriginal = JSON.stringify({ maxRequestDepth: 2 })
    const partialForm = channelPolicyFormFromJson(partialOriginal)
    expect(channelPolicyPatchFromForm(partialOriginal, { ...partialForm, maxRequestDepth: "", maxTokensPerChain: "1000", maxToolCallsPerChain: "3", maxCostMicrosPerChain: "900" })).toMatchObject({ maxRequestDepth: null, maxTokensPerChain: 1_000, maxToolCallsPerChain: 3, maxCostMicrosPerChain: 900 })
    expect(channelPolicyPatchFromForm(partialOriginal, { ...partialForm, maxRequestDepth: "" })).not.toHaveProperty("maxTokensPerChain")
    expect(channelPolicyPatchFromForm(partialOriginal, { ...partialForm, maxRequestDepth: "" })).not.toHaveProperty("maxRequestsPerWindow")
    const invalid: readonly [Partial<ChannelPolicyFormState>, RegExp][] = [
      [{ leaseMs: "0" }, /租约时长毫秒/], [{ maxAttempts: "1.5" }, /最大尝试次数/], [{ retryBaseMs: "-1" }, /重试基础退避毫秒/], [{ retryCapMs: "" }, /重试退避上限毫秒/],
      [{ maxRequestsPerWindow: "2", requestWindowMs: "" }, /必须同时填写或同时留空/], [{ maxRequestsPerWindow: "", requestWindowMs: "1000" }, /必须同时填写或同时留空/], [{ maxRequestsPerWindow: "0", requestWindowMs: "1000" }, /请求窗口上限/],
      [{ maxRequestDepth: "0" }, /最大请求深度/], [{ maxTokensPerChain: "2.5" }, /每链Token上限/], [{ maxToolCallsPerChain: "-3" }, /每链工具调用上限/], [{ maxCostMicrosPerChain: "1.5" }, /每链成本上限/], [{ maxCostMicrosPerChain: "9007199254740992" }, /每链成本上限/],
      [{ webhookFailureThreshold: "0" }, /自动停用阈值/], [{ webhookReplayCooldownMs: "-1" }, /重放冷却毫秒/], [{ webhookMaxReplays: "1.5" }, /重放次数上限/], [{ webhookProbeIntervalMs: "-1" }, /自动探测间隔毫秒/],
      [{ webhookProbeIntervalMs: "1000", webhookProbeMaxIntervalMs: "999" }, /最大探测间隔必须不小于自动探测间隔/], [{ webhookProbeMaxIntervalMs: "0" }, /最大探测间隔毫秒/], [{ webhookProbeJitterPercent: "101" }, /探测抖动百分比/], [{ webhookProbeJitterPercent: "-1" }, /探测抖动百分比/],
    ]
    for (const [change, pattern] of invalid) expect(() => channelPolicyPatchFromForm(JSON.stringify(PERSISTED_POLICY), { ...form, ...change })).toThrow(pattern)
  })

  it("edits every runtime budget/lease/webhook input, validates locally, keeps backend refusal local, and emits a partial patch with explicit clears", async () => {
    const updates: ChannelPolicyPatch[] = []
    const onUpdate = vi.fn(async (patch: ChannelPolicyPatch) => { updates.push(patch) })
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { policyJson: JSON.stringify(PERSISTED_POLICY), onUpdate })) })
    expect(container.querySelector("[data-channel-policy-editor]")).not.toBeNull()
    expect(container.querySelector("[data-channel-policy-runtime]")).not.toBeNull()
    expect(container.querySelector("[data-channel-policy-budgets]")).not.toBeNull()
    expect(container.querySelector("[data-channel-policy-webhook]")).not.toBeNull()
    const replacements: readonly [string, string][] = [
      ["策略租约毫秒", "22222"], ["策略最大尝试次数", "4"], ["策略重试基础毫秒", "1234"], ["策略重试上限毫秒", "5678"],
      ["策略请求窗口上限", "9"], ["策略请求窗口毫秒", "30000"], ["策略最大请求深度", "6"], ["策略最大Token用量", "7000"], ["策略最大工具调用数", "8"], ["策略最大成本微美元", "4321"],
      ["Webhook 自动停用阈值", "3"], ["Webhook 重放冷却毫秒", "0"], ["Webhook 重放次数上限", "2"], ["Webhook 自动探测间隔毫秒", "1500"], ["Webhook 最大探测间隔毫秒", "20000"], ["Webhook 探测抖动百分比", "15"],
    ]
    for (const [label] of replacements) expect(input(label).type).toBe("number")
    await act(async () => {
      for (const [label, value] of replacements) typeInto(input(label), value)
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    const changed: ChannelPolicyPatch = {
      leaseMs: 22_222, maxAttempts: 4, retryBaseMs: 1_234, retryCapMs: 5_678, maxRequestsPerWindow: 9, requestWindowMs: 30_000, maxRequestDepth: 6, maxTokensPerChain: 7_000, maxToolCallsPerChain: 8, maxCostMicrosPerChain: 4_321,
      webhookFailureThreshold: 3, webhookReplayCooldownMs: 0, webhookMaxReplays: 2, webhookProbeIntervalMs: 1_500, webhookProbeMaxIntervalMs: 20_000, webhookProbeJitterPercent: 15,
    }
    await until(() => { expect(updates).toEqual([changed]); expect(button("更新频道策略").disabled).toBe(false) })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("只接受显式 provider 上报的整数微美元")
    expect(container.textContent).toContain("不做币种换算或 DSH 缺失成本估算")
    expect(container.querySelector("[aria-label=\"Webhook 自动停用阈值\"]")).not.toBeNull()

    // Backend refusal stays local, leaves edited draft available for correction, and never mutates parent inventory.
    const refusal = vi.fn(async () => { throw new Error("forbidden: only a channel owner may update complete policy") })
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "refusal", policyJson: "{}", onUpdate: refusal })) })
    expect(input("策略租约毫秒").value).toBe("600000")
    expect(input("策略最大成本微美元").value).toBe("")
    await act(async () => { typeInto(input("策略租约毫秒"), "11111"); button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toBe("forbidden: only a channel owner may update complete policy") })
    expect(refusal).toHaveBeenCalledWith({ leaseMs: 11_111, maxAttempts: 3, retryBaseMs: 30_000, retryCapMs: 3_600_000, webhookFailureThreshold: 1, webhookReplayCooldownMs: 60_000, webhookMaxReplays: 3, webhookProbeIntervalMs: 0, webhookProbeMaxIntervalMs: 3_600_000, webhookProbeJitterPercent: 20 })
    expect(input("策略租约毫秒").value).toBe("11111")
    expect(button("更新频道策略").disabled).toBe(false)

    // Local validation blocks half throttles, fractional budgets, and out-of-range jitter before calling backend.
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "local-validation", policyJson: "{}", onUpdate: refusal })) })
    await act(async () => { typeInto(input("策略请求窗口上限"), "2"); button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toBe("请求窗口上限与请求窗口毫秒必须同时填写或同时留空") })
    await act(async () => { typeInto(input("策略请求窗口毫秒"), "5000"); typeInto(input("策略最大工具调用数"), "2.5"); button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toBe("每链工具调用上限 必须是 1 到 9007199254740991 之间的整数") })
    await act(async () => { typeInto(input("策略最大工具调用数"), "2"); typeInto(input("Webhook 探测抖动百分比"), "101"); button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toBe("探测抖动百分比 必须是 0 到 100 之间的整数") })
    expect(refusal).toHaveBeenCalledTimes(1)

    // Clearing previously configured optional limits sends explicit null only for those fields; absent optional fields remain omitted.
    const clearUpdates: ChannelPolicyPatch[] = []
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "clear", policyJson: JSON.stringify({ ...PERSISTED_POLICY, maxTokensPerChain: undefined }), onUpdate: async patch => { clearUpdates.push(patch) } })) })
    await act(async () => {
      typeInto(input("策略请求窗口上限"), "")
      typeInto(input("策略请求窗口毫秒"), "")
      typeInto(input("策略最大成本微美元"), "")
      typeInto(input("策略最大请求深度"), "12")
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(clearUpdates).toHaveLength(1) })
    expect(clearUpdates[0]).toMatchObject({ leaseMs: 123_456, maxRequestsPerWindow: null, requestWindowMs: null, maxRequestDepth: 12, maxCostMicrosPerChain: null, maxToolCallsPerChain: 11, webhookProbeJitterPercent: 35 })
    expect(clearUpdates[0]).not.toHaveProperty("maxTokensPerChain")
    expect(Object.prototype.hasOwnProperty.call(clearUpdates[0], "maxTokensPerChain")).toBe(false)
  })

  it("integrates with native ChannelPanel PAT MCP updatePolicy, refreshes GET truth, and shows backend tool errors locally", async () => {
    ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
    let policy: Record<string, unknown> = { leaseMs: 600_000, maxAttempts: 3, retryBaseMs: 30_000, retryCapMs: 3_600_000, maxRequestsPerWindow: 5, requestWindowMs: 1_000, maxRequestDepth: 2 }
    let detailReads = 0
    const calls: { path: string; method: string; init?: RequestInit }[] = []
    const actions: { action: string; args: Record<string, unknown> }[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg)); const init = initArg ?? {}, method = init.method ?? "GET"; calls.push({ path: url.pathname, method, init })
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Policy Runtime" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") { detailReads += 1; return json({ ok: true, result: { channel: { id: "CHN-1", name: "Policy Runtime", policyJson: JSON.stringify(policy) }, participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], usage: [], webhooks: [], webhookDeliveries: [], webhookAlerts: [], cursor: { lastReadSeq: 1, lastAckedSeq: 1 } } }) }
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [] } })
      if (url.pathname === "/mcp") {
        const rpc = JSON.parse(String(init.body)) as { params: { arguments: { action: string } & Record<string, unknown> } }
        const { action, ...args } = rpc.params.arguments; actions.push({ action, args })
        if (action !== "updatePolicy") throw new Error(`unexpected action ${action}`)
        const patch = args["policy"] as Record<string, unknown>
        if (patch["leaseMs"] === 999_999) return json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "policy.leaseMs rejected by backend" }] } })
        const next = { ...policy }
        for (const [key, value] of Object.entries(patch)) { if (value === null) delete next[key]; else if (value !== undefined) next[key] = value }
        if (next["webhookProbeJitterPercent"] === undefined) next["webhookProbeJitterPercent"] = 20
        policy = next
        return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ id: "CHN-1", name: "Policy Runtime", policyJson: JSON.stringify(policy), workspaceId: "WS-1" }) }] } })
      }
      throw new Error(`unexpected ${method} ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    await act(async () => { root.render(createElement(ChannelPanel)) })
    expect(container.querySelector('[aria-label="Webhook 用途"]')).toBeNull()
    await act(async () => { typeInto(input("Matter PAT"), "memory-owner-pat"); button("连接").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(container.textContent).toContain("CHN-1 · Policy Runtime") })
    await act(async () => { button("CHN-1 · Policy Runtime").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector("[data-channel-policy-editor]")).not.toBeNull()
      expect(input("策略租约毫秒").value).toBe("600000")
      expect(input("策略请求窗口上限").value).toBe("5")
      expect(input("策略请求窗口毫秒").value).toBe("1000")
      expect(input("策略最大请求深度").value).toBe("2")
      expect(input("策略最大Token用量").value).toBe("")
      expect(input("策略最大工具调用数").value).toBe("")
      expect(input("策略最大成本微美元").value).toBe("")
      expect(input("Webhook 自动停用阈值").value).toBe("1")
      expect(input("Webhook 最大探测间隔毫秒").value).toBe("3600000")
      expect(input("Webhook 探测抖动百分比").value).toBe("20")
    })
    // The old six-field WebhookPolicyEditor is replaced by one complete editor mounted from GET policyJson.
    expect(container.querySelector('[aria-label="Webhook 治理策略"]')).toBeNull()
    const readsBefore = detailReads
    const expectedPatch = {
      leaseMs: 120_000, maxAttempts: 4, retryBaseMs: 10_000, retryCapMs: 50_000,
      maxRequestsPerWindow: null, requestWindowMs: null, maxRequestDepth: null, maxToolCallsPerChain: 4, maxCostMicrosPerChain: 2_500,
      webhookFailureThreshold: 2, webhookReplayCooldownMs: 1_000, webhookMaxReplays: 1, webhookProbeIntervalMs: 1_000, webhookProbeMaxIntervalMs: 5_000, webhookProbeJitterPercent: 25,
    }
    await act(async () => {
      typeInto(input("策略租约毫秒"), "120000")
      typeInto(input("策略最大尝试次数"), "4")
      typeInto(input("策略重试基础毫秒"), "10000")
      typeInto(input("策略重试上限毫秒"), "50000")
      typeInto(input("策略请求窗口上限"), "")
      typeInto(input("策略请求窗口毫秒"), "")
      typeInto(input("策略最大请求深度"), "")
      typeInto(input("策略最大工具调用数"), "4")
      typeInto(input("策略最大成本微美元"), "2500")
      typeInto(input("Webhook 自动停用阈值"), "2")
      typeInto(input("Webhook 重放冷却毫秒"), "1000")
      typeInto(input("Webhook 重放次数上限"), "1")
      typeInto(input("Webhook 自动探测间隔毫秒"), "1000")
      typeInto(input("Webhook 最大探测间隔毫秒"), "5000")
      typeInto(input("Webhook 探测抖动百分比"), "25")
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => {
      expect(actions).toEqual([{ action: "updatePolicy", args: { channelId: "CHN-1", policy: expectedPatch } }])
      expect(detailReads).toBeGreaterThan(readsBefore)
      // Remounted from refreshed GET policyJson: cleared fields blank, explicit values persisted, absent optional budget still omitted.
      expect(input("策略租约毫秒").value).toBe("120000")
      expect(input("策略请求窗口上限").value).toBe("")
      expect(input("策略最大请求深度").value).toBe("")
      expect(input("策略最大Token用量").value).toBe("")
      expect(input("策略最大工具调用数").value).toBe("4")
      expect(input("策略最大成本微美元").value).toBe("2500")
      expect(input("Webhook 最大探测间隔毫秒").value).toBe("5000")
      expect(input("Webhook 探测抖动百分比").value).toBe("25")
      expect(container.querySelector("[data-channel-policy-error]")).toBeNull()
    })
    expect(policy).not.toHaveProperty("maxRequestsPerWindow")
    expect(policy).not.toHaveProperty("requestWindowMs")
    expect(policy).not.toHaveProperty("maxRequestDepth")
    expect(policy).not.toHaveProperty("maxTokensPerChain")
    expect(policy).toMatchObject({ leaseMs: 120_000, maxAttempts: 4, maxToolCallsPerChain: 4, maxCostMicrosPerChain: 2_500, webhookProbeMaxIntervalMs: 5_000 })
    const successWrite = actions.length
    const readsAfterSuccess = detailReads
    // Owner PAT is the only authorization carrier. A backend rejection remains local with the edited draft and no refreshed policy.
    await act(async () => {
      typeInto(input("策略租约毫秒"), "999999")
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toBe("policy.leaseMs rejected by backend") })
    expect(actions).toHaveLength(successWrite + 1)
    expect(actions.at(-1)?.action).toBe("updatePolicy")
    expect((actions.at(-1)?.args["policy"] as Record<string, unknown>)["leaseMs"]).toBe(999_999)
    expect(input("策略租约毫秒").value).toBe("999999")
    expect(detailReads).toBe(readsAfterSuccess)
    expect(policy["leaseMs"]).toBe(120_000)
    const writes = calls.filter(call => call.path === "/mcp")
    expect(writes).toHaveLength(2)
    expect(writes.every(call => new Headers(call.init?.headers).get("authorization") === "Bearer memory-owner-pat")).toBe(true)
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it("projects, validates, adds, edits, removes and clears named multi-window request quota rules", async () => {
    const rules = [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 5, windowMs: 60_000 }]
    const withRules = JSON.stringify({ ...PERSISTED_POLICY, requestWindows: rules })
    const drafts = channelRequestWindowsFromJson(withRules)
    expect(drafts).toEqual([{ name: "burst", maxRequests: "2", windowMs: "1000" }, { name: "sustained", maxRequests: "5", windowMs: "60000" }])
    expect(channelRequestWindowsFromJson(JSON.stringify(PERSISTED_POLICY))).toEqual([])
    expect(channelRequestWindowsFromJson(JSON.stringify({ requestWindows: "broken" }))).toEqual([])
    expect(channelRequestWindowsFromJson(JSON.stringify({ requestWindows: [null, { name: 7, maxRequests: -1, windowMs: "x" }] }))).toEqual([{ name: "", maxRequests: "-1", windowMs: "" }])
    const form = channelPolicyFormFromJson(withRules)
    expect(channelPolicyPatchFromForm(withRules, form, drafts).requestWindows).toEqual(rules)
    const edited: readonly ChannelRequestWindowRuleDraft[] = [{ name: " burst ", maxRequests: " 3 ", windowMs: " 2000 " }, { name: "生长窗口", maxRequests: "9", windowMs: "300000" }]
    const patch = channelPolicyPatchFromForm(withRules, form, edited)
    expect(patch.requestWindows).toEqual([{ name: "burst", maxRequests: 3, windowMs: 2_000 }, { name: "生长窗口", maxRequests: 9, windowMs: 300_000 }])
    expect(patch).toMatchObject({ maxRequestsPerWindow: 7, requestWindowMs: 60_000 })
    expect(channelPolicyPatchFromForm(withRules, form, [])).toMatchObject({ requestWindows: null })
    expect(channelPolicyPatchFromForm(JSON.stringify(PERSISTED_POLICY), form, [])).not.toHaveProperty("requestWindows")
    const invalid: readonly [readonly ChannelRequestWindowRuleDraft[], RegExp][] = [
      [[{ name: "", maxRequests: "1", windowMs: "1" }], /规则名/],
      [[{ name: "  ", maxRequests: "1", windowMs: "1" }], /规则名/],
      [[{ name: "x".repeat(65), maxRequests: "1", windowMs: "1" }], /规则名/],
      [[{ name: "bad\nname", maxRequests: "1", windowMs: "1" }], /规则名/],
      [[{ name: "Burst", maxRequests: "1", windowMs: "1" }, { name: " burst ", maxRequests: "2", windowMs: "2" }], /重复/],
      [[{ name: "burst", maxRequests: "0", windowMs: "1" }], /上限 必须是正整数/],
      [[{ name: "burst", maxRequests: "1.5", windowMs: "1" }], /上限 必须是正整数/],
      [[{ name: "burst", maxRequests: "1", windowMs: "-1" }], /窗口毫秒 必须是正整数/],
      [[{ name: "burst", maxRequests: "1", windowMs: "9007199254740992" }], /窗口毫秒 必须是正整数/],
      [Array.from({ length: MAX_CHANNEL_REQUEST_WINDOWS + 1 }, (_, index) => ({ name: `r${String(index)}`, maxRequests: "1", windowMs: "1" })), /最多 16 条/],
    ]
    for (const [candidate, pattern] of invalid) expect(() => channelPolicyPatchFromForm(withRules, form, candidate)).toThrow(pattern)

    const updates: ChannelPolicyPatch[] = []
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "rules-edit", policyJson: withRules, onUpdate: async value => { updates.push(value) } })) })
    expect(container.querySelector("[data-channel-policy-request-windows]")).not.toBeNull()
    expect(container.querySelectorAll("[data-channel-policy-rule]")).toHaveLength(2)
    expect(input("配额规则名 1").value).toBe("burst")
    expect(input("配额规则上限 1").value).toBe("2")
    expect(input("配额规则窗口毫秒 1").value).toBe("1000")
    expect(input("配额规则名 2").value).toBe("sustained")
    await act(async () => { button("添加配额规则").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(container.querySelectorAll("[data-channel-policy-rule]")).toHaveLength(3)
    await act(async () => {
      typeInto(input("配额规则上限 2"), "6")
      typeInto(input("配额规则名 3"), " daily ")
      typeInto(input("配额规则上限 3"), "9")
      typeInto(input("配额规则窗口毫秒 3"), "300000")
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(updates).toHaveLength(1) })
    expect(updates[0]?.requestWindows).toEqual([
      { name: "burst", maxRequests: 2, windowMs: 1_000 },
      { name: "sustained", maxRequests: 6, windowMs: 60_000 },
      { name: "daily", maxRequests: 9, windowMs: 300_000 },
    ])

    const clears: ChannelPolicyPatch[] = []
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "rules-clear", policyJson: withRules, onUpdate: async value => { clears.push(value) } })) })
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      const remove = container.querySelector('[data-channel-policy-remove-rule="0"]') as HTMLButtonElement | null
      expect(remove).not.toBeNull()
      await act(async () => { remove?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
      expect(container.querySelectorAll("[data-channel-policy-rule]")).toHaveLength(remaining - 1)
    }
    await act(async () => { button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(clears).toHaveLength(1) })
    expect(clears[0]?.requestWindows).toBeNull()
    expect(clears[0]).toMatchObject({ maxRequestsPerWindow: 7, requestWindowMs: 60_000 })
    expect(container.querySelectorAll("[data-channel-policy-rule]")).toHaveLength(0)

    const refusal = vi.fn(async () => { throw new Error("backend refused rules") })
    await act(async () => { root.render(createElement(ChannelPolicyEditor, { key: "rules-local-error", policyJson: withRules, onUpdate: refusal })) })
    await act(async () => {
      typeInto(input("配额规则名 2"), "BURST")
      button("更新频道策略").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => { expect(container.querySelector("[data-channel-policy-error]")?.textContent).toContain("重复（不区分大小写）") })
    expect(refusal).not.toHaveBeenCalled()
    expect(input("配额规则名 2").value).toBe("BURST")
  })

})
