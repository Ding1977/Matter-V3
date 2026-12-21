// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { ChannelPanel, RUNTIME_CONFIG_GLOBAL, UsageLedger, formatMicrosAsUsd, summarizeUsage } from "../src/client/ChannelPanel.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("explicit usage and cost caliber projection", () => {
  it("formats exact USD decimals from integer micros without floating point", () => {
    expect(formatMicrosAsUsd(0n)).toBe("0")
    expect(formatMicrosAsUsd(1n)).toBe("0.000001")
    expect(formatMicrosAsUsd(10_000n)).toBe("0.01")
    expect(formatMicrosAsUsd(1_234_567n)).toBe("1.234567")
    expect(formatMicrosAsUsd(1_000_000n)).toBe("1")
    expect(formatMicrosAsUsd(10_852n)).toBe("0.010852")
    expect(formatMicrosAsUsd(123_456_789_012_345n)).toBe("123456789.012345")
    expect(() => formatMicrosAsUsd(-1n)).toThrow(/non-negative/)
  })

  it("counts explicit cost only, keeps missing or malformed metrics unknown and never returns a zero substitute", () => {
    expect(summarizeUsage(undefined)).toMatchObject({ totalRecords: 0, rows: [], reportedCostRows: 0, unknownCostRows: 0, knownCostMicros: null })
    expect(summarizeUsage({ usage: "not-an-array" })).toMatchObject({ totalRecords: 0, knownCostMicros: null })
    const summary = summarizeUsage([
      { handoffId: "DSP-1", attemptCount: 1, rootRequestMessageId: "MSG-1", tokenUnits: 120, toolCalls: 2, costMicros: 1_234_567, source: "provider:usd", recordedAt: 10 },
      { handoffId: "DSP-2", attemptCount: 1, tokenUnits: 0, toolCalls: 0, costMicros: 0, source: "provider:zero", recordedAt: 0 },
      { handoffId: "DSP-3", attemptCount: 2, source: "dsh-acp:usage_update.used.max+unique.tool_call", recordedAt: 20 },
      { handoffId: "DSP-4", attemptCount: 1, tokenUnits: -1, toolCalls: 1.5, costMicros: "10", source: "", recordedAt: -1 },
      null,
    ])
    expect(summary.totalRecords).toBe(5)
    expect(summary.reportedCostRows).toBe(2)
    expect(summary.unknownCostRows).toBe(3)
    expect(summary.knownCostMicros).toBe(1_234_567n)
    expect(summary.reportedTokenRows).toBe(2)
    expect(summary.unknownTokenRows).toBe(3)
    expect(summary.reportedToolCallRows).toBe(2)
    expect(summary.unknownToolCallRows).toBe(3)
    expect(summary.rows[0]).toMatchObject({ handoffId: "DSP-1", tokenUnits: 120, toolCalls: 2, costMicros: 1_234_567, source: "provider:usd", recordedAt: 10 })
    expect(summary.rows[1]).toMatchObject({ handoffId: "DSP-2", tokenUnits: 0, toolCalls: 0, costMicros: 0 })
    expect(summary.rows[2]).toMatchObject({ handoffId: "DSP-3", attemptCount: 2, source: "dsh-acp:usage_update.used.max+unique.tool_call" })
    expect(summary.rows[2]?.costMicros).toBeUndefined()
    expect(summary.rows[2]?.tokenUnits).toBeUndefined()
    expect(summary.rows[2]?.toolCalls).toBeUndefined()
    expect(summary.rows[3]).toMatchObject({ index: 3, handoffId: "DSP-4", attemptCount: 1 })
    expect(summary.rows[3]?.costMicros).toBeUndefined()
    expect(summary.rows[3]?.tokenUnits).toBeUndefined()
    expect(summary.rows[3]?.toolCalls).toBeUndefined()
    expect(summary.rows[3]?.source).toBeUndefined()
    expect(summary.rows[3]?.recordedAt).toBeUndefined()
    expect(summary.rows[4]).toEqual({ index: 4 })

    const allUnknown = summarizeUsage([{ handoffId: "DSP-A", tokenUnits: Number.NaN, costMicros: Number.POSITIVE_INFINITY }, { handoffId: "DSP-B", costMicros: -5 }])
    expect(allUnknown).toMatchObject({ totalRecords: 2, reportedCostRows: 0, unknownCostRows: 2, knownCostMicros: null, reportedTokenRows: 0, unknownTokenRows: 2, reportedToolCallRows: 0, unknownToolCallRows: 2 })
    const onlyZero = summarizeUsage([{ handoffId: "DSP-Z", costMicros: 0 }])
    expect(onlyZero.knownCostMicros).toBe(0n)
    expect(onlyZero.reportedCostRows).toBe(1)
    expect(onlyZero.unknownCostRows).toBe(0)
  })
})

describe("native UsageLedger component", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement("div"); document.body.append(container); root = createRoot(container)
    mocks.run.mockReset()
  })
  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
    vi.restoreAllMocks()
  })

  it("renders known provider micro-USD separately from unknown costs and non-monetary token/tool units", async () => {
    const usage = [
      { handoffId: "DSP-1", attemptCount: 1, tokenUnits: 17, toolCalls: 1, costMicros: 1_234_567, source: "provider:usd", recordedAt: 101 },
      { handoffId: "DSP-2", attemptCount: 1, tokenUnits: 3, source: "dsh-acp:usage_update.used.max+unique.tool_call", recordedAt: 202 },
      { handoffId: "DSP-3", attemptCount: 2, tokenUnits: 0, toolCalls: 0, costMicros: 0, source: "provider:zero", recordedAt: 303 },
      { handoffId: "DSP-4", attemptCount: 1, tokenUnits: 2.5, toolCalls: "3", costMicros: -1, source: "", recordedAt: -1 },
    ]
    await act(async () => { root.render(createElement(UsageLedger, { usage })) })
    const section = container.querySelector('[data-channel-usage-ledger="true"]')
    expect(section?.getAttribute("aria-label")).toBe("显式用量与费用口径")
    expect(section?.getAttribute("data-usage-total")).toBe("4")
    expect(section?.querySelector("h4")?.textContent).toBe("显式用量与费用口径")
    const summary = section?.querySelector("[data-usage-cost-summary]")
    expect(summary?.getAttribute("data-usage-cost-summary")).toBe("reported")
    expect(summary?.textContent).toContain("已报告成本合计：1234567 µUSD（1.234567 USD）")
    expect(summary?.textContent).toContain("显式上报 2 条 · 未知 2 条（未计入合计）")
    const nonmonetary = section?.querySelector("[data-usage-nonmonetary-summary]")?.textContent ?? ""
    expect(nonmonetary).toContain("token units 有报告 3 条 / 未知 1 条")
    expect(nonmonetary).toContain("仅按各 provider 原始单位逐条展示，不跨来源合计、不视为货币")
    expect(nonmonetary).toContain("工具调用有报告 2 条 / 未知 2 条")
    const rows = [...(section?.querySelectorAll("[data-usage-row]") ?? [])]
    expect(rows).toHaveLength(4)
    expect(rows[0]?.textContent).toContain("DSP-1 · attempt 1")
    expect(rows[0]?.querySelector('[data-usage-token="reported"]')?.textContent).toBe("17")
    expect(rows[0]?.querySelector('[data-usage-tool-calls="reported"]')?.textContent).toBe("1")
    expect(rows[0]?.querySelector('[data-usage-cost="reported"]')?.textContent).toBe("1234567 µUSD")
    expect(rows[0]?.querySelector("[data-usage-source-label]")?.textContent).toBe("provider:usd")

    expect(rows[1]?.getAttribute("data-usage-source")).toBe("dsh-acp:usage_update.used.max+unique.tool_call")
    expect(rows[1]?.querySelector('[data-usage-token="reported"]')?.textContent).toBe("3")
    expect(rows[1]?.querySelector("[data-usage-tool-calls]")?.getAttribute("data-usage-tool-calls")).toBe("unknown")
    expect(rows[1]?.querySelector("[data-usage-tool-calls]")?.textContent).toBe("未知")
    expect(rows[1]?.querySelector("[data-usage-cost]")?.getAttribute("data-usage-cost")).toBe("unknown")
    expect(rows[1]?.querySelector("[data-usage-cost]")?.textContent).toBe("未知（provider 未报告）")
    expect(rows[1]?.textContent).not.toContain("0 µUSD")

    expect(rows[2]?.querySelector('[data-usage-token="reported"]')?.textContent).toBe("0")
    expect(rows[2]?.querySelector('[data-usage-tool-calls="reported"]')?.textContent).toBe("0")
    expect(rows[2]?.querySelector('[data-usage-cost="reported"]')?.textContent).toBe("0 µUSD")

    expect(rows[3]?.querySelector('[data-usage-token="unknown"]')?.textContent).toBe("未知")
    expect(rows[3]?.querySelector('[data-usage-tool-calls="unknown"]')?.textContent).toBe("未知")
    expect(rows[3]?.querySelector('[data-usage-cost="unknown"]')?.textContent).toBe("未知（provider 未报告）")
    expect(rows[3]?.querySelector("[data-usage-source-label]")?.textContent).toBe("来源未注明")
    expect(rows[3]?.querySelector("[data-usage-recorded-at]")?.textContent).toBe("记录时间未注明")
    expect(rows[3]?.textContent).toContain("未注明")

    const caliber = section?.querySelector("[data-usage-caliber]")?.textContent ?? ""
    expect(caliber).toContain("成本只接受 provider 显式上报的非负整数微美元（µUSD，1 USD = 1,000,000 µUSD）")
    expect(caliber).toContain("不换汇")
    expect(caliber).toContain("不由 token units 或工具调用推算")
    expect(caliber).toContain("DSH 等未报告的成本保持未知而非 0")
    expect(section?.querySelectorAll("button, input, form, a")).toHaveLength(0)
  })

  it("shows no fabricated zero total when there are no records or when every record lacks cost", async () => {
    await act(async () => { root.render(createElement(UsageLedger, { usage: undefined })) })
    expect(container.textContent).toContain("尚无显式用量记录；缺失成本不会按 0 显示。")
    expect(container.querySelector('[data-channel-usage-ledger="true"]')?.getAttribute("data-usage-total")).toBe("0")
    expect(container.querySelector("[data-usage-table]")).toBeNull()
    expect(container.querySelectorAll("[data-usage-cost]")).toHaveLength(0)
    expect(container.textContent).not.toContain("已报告成本合计")

    await act(async () => { root.render(createElement(UsageLedger, { usage: [{ handoffId: "DSP-DSH", attemptCount: 1, tokenUnits: 42, source: "dsh-acp:usage_update.used.max+unique.tool_call", recordedAt: 7 }] })) })
    const summary = container.querySelector("[data-usage-cost-summary]")
    expect(summary?.getAttribute("data-usage-cost-summary")).toBe("none")
    expect(summary?.textContent).toContain("已报告成本合计：无可汇总值")
    expect(summary?.textContent).toContain("显式上报 0 条 · 未知 1 条（未计入合计）")
    expect(container.querySelectorAll("[data-usage-row]")).toHaveLength(1)
    expect(container.querySelector("[data-usage-cost]")?.getAttribute("data-usage-cost")).toBe("unknown")
    expect(container.querySelectorAll('[data-usage-cost="reported"]')).toHaveLength(0)
  })

  it("is wired to the authoritative GET detail usage in the native ChannelPanel", async () => {
    ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
    mocks.run.mockImplementation((options: { signal: AbortSignal; onState?: (state: string, failures: number) => void }) => {
      options.onState?.("live", 0)
      return new Promise<void>(resolve => { if (options.signal.aborted) resolve(); else options.signal.addEventListener("abort", () => resolve(), { once: true }) })
    })
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    const requested: string[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request) => {
      const url = new URL(String(inputArg)); requested.push(url.pathname)
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-USAGE", name: "Usage Caliber Drill" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-USAGE") return json({ ok: true, result: {
        channel: { id: "CHN-USAGE", name: "Usage Caliber Drill", policyJson: "{}" },
        participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], approvals: [], webhooks: [], webhookDeliveries: [], webhookAlerts: [],
        usage: [
          { handoffId: "DSP-10", attemptCount: 1, tokenUnits: 119, toolCalls: 1, source: "opencode-json:step_finish.tokens+cost+unique.tool_use", recordedAt: 1_000 },
          { handoffId: "DSP-11", attemptCount: 1, tokenUnits: 23, source: "dsh-acp:usage_update.used.max+unique.tool_call", recordedAt: 2_000 },
        ],
        cursor: { lastReadSeq: 1, lastAckedSeq: 1 },
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-USAGE/messages") return json({ ok: true, result: { messages: [] } })
      throw new Error(`unexpected route ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    await act(async () => { root.render(createElement(ChannelPanel)) })
    const input = container.querySelector('[aria-label="Matter PAT"]') as HTMLInputElement
    const connect = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === "连接") as HTMLButtonElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "memory-usage-pat")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      connect.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    const start = Date.now()
    let channelButton: HTMLButtonElement | undefined
    while (Date.now() - start < 1_500) {
      channelButton = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.includes("CHN-USAGE")) as HTMLButtonElement | undefined
      if (channelButton !== undefined) break
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    expect(channelButton).toBeDefined()
    await act(async () => { channelButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    const deadline = Date.now() + 1_500
    while (Date.now() < deadline && container.querySelector("[data-channel-usage-ledger]") === null) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    const ledger = container.querySelector("[data-channel-usage-ledger]")
    expect(ledger).not.toBeNull()
    expect(ledger?.querySelector('[data-usage-cost-summary="none"]')?.textContent).toContain("已报告成本合计：无可汇总值")
    expect(ledger?.querySelectorAll("[data-usage-row]")).toHaveLength(2)
    expect(ledger?.querySelectorAll('[data-usage-cost="unknown"]')).toHaveLength(2)
    expect(ledger?.textContent).toContain("非货币")
    expect(container.textContent).toContain("Webhook 投递：0 条")
    expect(requested).toContain("/api/v1/agent-channels/CHN-USAGE")
    expect(storageSet).not.toHaveBeenCalled()
  })
})
