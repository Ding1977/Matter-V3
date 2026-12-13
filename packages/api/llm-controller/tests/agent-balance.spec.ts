import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { AgentCatalogSource, LlmCatalogBus, MemoryCatalogStore, type AgentCatalogRead } from "@matter/llm-catalog"
import { JsonLedgerRepository } from "@matter/llm-ledger"
import { LlmController } from "../src/controller.ts"
import { agentBalanceFailure, agentBalanceFetch } from "../src/host.ts"

describe("agent balance projection", () => {
  it("maps quota windows into ledger balances", () => {
    const result = agentBalanceFetch("qoder-agent", [
      { id: "plan", label: "Plan", unit: "credits", used: 25, limit: 100, resetsAt: "2026-12-14T00:00:00.000Z" },
      { id: "requests", label: "Requests", unit: "requests", used: 3 },
    ], "2026-12-13T00:00:00.000Z")

    expect(result).toEqual({
      ok: true,
      provider: "qoder-agent",
      fetchedAt: "2026-12-13T00:00:00.000Z",
      windows: [
        {
          id: "plan",
          label: "Plan",
          unit: "credit",
          quotaTotal: 100,
          quotaUsed: 25,
          quotaRemaining: 75,
          resetAt: "2026-12-14T00:00:00.000Z",
        },
        {
          id: "requests",
          label: "Requests",
          unit: "request",
          quotaUsed: 3,
        },
      ],
    })
  })

  it("projects an agent route into the catalog and provider card", async () => {
    const read: AgentCatalogRead = {
      async listModels() {
        return [{ provider: "qoder-agent", id: "qmodel", name: "Qmodel", inputModalities: ["text"] }]
      },
      async resolveModelInfo() {
        return {
          provider: "qoder-agent",
          id: "qmodel",
          name: "Qmodel",
          inputModalities: ["text"],
          context: { contextWindow: 200_000 },
          reasoning: { efforts: [{ id: "high", name: "High" }], defaultEffort: "high" },
        }
      },
    }
    const catalog = new LlmCatalogBus(new MemoryCatalogStore())
    catalog.registerSource(new AgentCatalogSource({ routes: [{ provider: "qoder-agent" }], llm: read }))
    catalog.manage("qoder-agent")
    await catalog.sync("qoder-agent")

    const dir = mkdtempSync(join(tmpdir(), "agent-balance-"))
    try {
      const accounting = new LlmAccounting(new MemoryAccountingStore(), new JsonLedgerRepository(join(dir, "ledger.json")))
      accounting.applyBalance(agentBalanceFetch("qoder-agent", [
        { id: "plan", label: "Plan", unit: "credits", used: 25, limit: 100 },
      ]))
      const controller = new LlmController(catalog, accounting)

      expect(controller.listModels("qoder-agent")).toHaveLength(1)
      expect(controller.listProviders()).toMatchObject([{
        provider: "qoder-agent",
        modelCount: 1,
        balances: [{ windowId: "plan", unit: "credit", quotaRemaining: 75 }],
      }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("grades agent quota failures for the ledger", () => {
    expect(agentBalanceFailure("qoder-agent", { failure: { code: "AUTH" } })).toMatchObject({
      ok: false,
      errorKind: "auth",
    })
    expect(agentBalanceFailure("qoder-agent", { failure: { code: "ACCOUNT_QUOTA" } })).toMatchObject({
      ok: false,
      errorKind: "quota",
    })
    expect(agentBalanceFailure("qoder-agent", { code: "TRANSPORT" })).toMatchObject({
      ok: false,
      errorKind: "network",
    })
    expect(agentBalanceFailure("qoder-agent", new Error("bad shape"))).toMatchObject({
      ok: false,
      errorKind: "upstream-changed",
      message: "bad shape",
    })
  })
})
