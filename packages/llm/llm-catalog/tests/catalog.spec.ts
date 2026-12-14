import { describe, expect, it } from "vitest"
import { LlmEventBus, withFactsHash, type CatalogModel, type CatalogSnapshot, type CatalogSource, type CatalogSourceResult } from "@matter/llm-catalog-kit"
import { LlmCatalogBus } from "../src/bus.ts"
import { mergeSnapshots } from "../src/merge.ts"
import { MemoryCatalogStore } from "../src/store.ts"

function model(id: string, contextWindow = 100_000, name = `DeepSeek ${id}`): CatalogModel {
  return withFactsHash({
    provider: "deepseek",
    id,
    name,
    displayName: name,
    type: "chat",
    api: "openai-completions",
    contextWindow,
    maxTokens: 8_000,
    inputModalities: ["text"],
    source: "pi-ai",
  })
}

class FakeSource implements CatalogSource {
  public readonly id = "pi-ai"
  public models: CatalogModel[]
  public fail = false

  public constructor(models: CatalogModel[]) {
    this.models = models
  }

  public supports(provider: string): boolean {
    return provider === "deepseek"
  }

  public listProviders(): readonly { provider: string; displayName: string }[] {
    return [{ provider: "deepseek", displayName: "DeepSeek" }]
  }

  public async snapshot(provider: string): Promise<CatalogSourceResult> {
    if (this.fail) return { ok: false, applicable: true, error: "upstream down" }
    const snapshot: CatalogSnapshot = {
      provider,
      source: "pi-ai",
      version: `v-${this.models.map((item) => item.factsHash).join("-")}`,
      observedAt: "2026-12-10T00:00:00.000Z",
      providerFacts: { provider, displayName: "DeepSeek" },
      models: this.models,
    }
    return { ok: true, applicable: true, snapshot }
  }
}

function setup(models: CatalogModel[]): { bus: LlmCatalogBus; source: FakeSource; events: LlmEventBus } {
  const events = new LlmEventBus()
  const bus = new LlmCatalogBus(new MemoryCatalogStore(), {
    now: () => new Date("2026-12-10T00:00:00.000Z"),
    events,
  })
  const source = new FakeSource(models)
  bus.registerSource(source)
  return { bus, source, events }
}

describe("catalog bus", () => {
  it("syncs a provider and exposes selectable rows", async () => {
    const { bus } = setup([model("a"), model("b")])
    const result = await bus.sync("deepseek")
    expect(result.ok).toBe(true)
    expect(result.created).toBe(2)
    expect(bus.listModels("deepseek")).toHaveLength(2)
    expect(bus.selectableOverview().total).toBe(2)
    expect(bus.directory("deepseek").served("deepseek")).toBe("all")
  })

  it("skips the sources inside the caller's freshness window", async () => {
    const { bus } = setup([model("a")])
    let reads = 0
    bus.registerSource({
      id: "pi-ai" as never,
      supports: (provider: string) => provider === "deepseek",
      listProviders: () => [{ provider: "deepseek", displayName: "DeepSeek" }],
      snapshot: async (provider: string) => {
        reads += 1
        return {
          ok: true as const,
          applicable: true as const,
          snapshot: {
            provider,
            source: "pi-ai" as never,
            version: `v${String(reads)}`,
            observedAt: "2026-12-10T00:00:00.000Z",
            providerFacts: { provider, displayName: "DeepSeek" },
            models: [model("a")],
          },
        }
      },
    })
    await bus.sync("deepseek", { minIntervalMs: 60_000 })
    const skipped = await bus.sync("deepseek", { minIntervalMs: 60_000 })
    expect(reads).toBe(1)
    expect(skipped.skipped).toBe(true)
    expect(skipped.ok).toBe(true)
  })

  it("separates hidden from blocked", async () => {
    const { bus, source } = setup([model("a"), model("b")])
    await bus.sync("deepseek")
    bus.patchOverlay("deepseek", "a", { hidden: true })
    bus.patchOverlay("deepseek", "b", { blocked: true })
    const rows = bus.listModels("deepseek")
    const a = rows.find((row) => row.model === "a")
    const b = rows.find((row) => row.model === "b")
    expect(a?.selectable).toBe(false)
    expect(a?.served).toBe(true)
    expect(b?.served).toBe(true)
    expect(bus.directory("deepseek").blocked("deepseek")).toEqual(["b"])
    expect(bus.directory("deepseek").served("deepseek")).toBe("all")
    source.models = [model("a", 200_000), model("b")]
    await bus.sync("deepseek")
    expect(rows.find((row) => row.model === "a")?.hidden).toBe(true)
  })

  it("reads each provider through the directory argument", async () => {
    const events = new LlmEventBus()
    const bus = new LlmCatalogBus(new MemoryCatalogStore(), { events })
    const source: CatalogSource = {
      id: "pi-ai",
      supports: (provider) => provider === "a" || provider === "b",
      listProviders: () => [
        { provider: "a", displayName: "A" },
        { provider: "b", displayName: "B" },
      ],
      async snapshot(provider) {
        const { factsHash: _hash, ...base } = model("x")
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider,
            source: "pi-ai",
            version: provider,
            observedAt: "2026-12-10T00:00:00.000Z",
            models: [withFactsHash({ ...base, provider })],
          },
        }
      },
    }
    bus.registerSource(source)
    await bus.sync("a")
    await bus.sync("b")
    bus.patchOverlay("a", "x", { blocked: true })
    bus.patchOverlay("b", "x", { hidden: true })
    const directory = bus.directory("a")
    expect(directory.blocked("a")).toEqual(["x"])
    expect(directory.blocked("b")).toEqual([])
    expect(directory.selectable("b")).toEqual([])
  })

  it("honors provider disable and subset serving", async () => {
    const { bus } = setup([model("a"), model("b")])
    await bus.sync("deepseek")
    bus.setProviderEnabled("deepseek", false)
    expect(bus.selectableOverview().total).toBe(0)
    bus.setProviderEnabled("deepseek", true)
    bus.setServingMode("deepseek", "subset", ["a"])
    expect(bus.directory("deepseek").served("deepseek")).toEqual(["a"])
    bus.recordServing("deepseek", ["a"])
    const rows = bus.listModels("deepseek")
    expect(rows.find((row) => row.model === "a")?.served).toBe(true)
    expect(rows.find((row) => row.model === "b")?.served).toBe(false)
  })

  it("marks an absent model gone only after two successful misses", async () => {
    const { bus, source } = setup([model("a"), model("b")])
    await bus.sync("deepseek")
    source.models = [model("a")]
    await bus.sync("deepseek")
    expect(bus.listModels("deepseek").find((row) => row.model === "b")?.status).toBe("known")
    await bus.sync("deepseek")
    expect(bus.listModels("deepseek").find((row) => row.model === "b")?.status).toBe("gone")
  })

  it("does not mark gone when a source fails", async () => {
    const { bus, source } = setup([model("a"), model("b")])
    await bus.sync("deepseek")
    source.models = [model("a")]
    source.fail = true
    const result = await bus.sync("deepseek")
    expect(result.ok).toBe(false)
    expect(bus.listModelSources("deepseek")[0]?.lastError).toBe("upstream down")
    expect(bus.listModels("deepseek").find((row) => row.model === "b")?.status).toBe("known")
  })

  it("keeps compat when merging a lower-priority source", () => {
    const high = withFactsHash({
      ...model("a"),
      compat: { thinkingFormat: "deepseek" },
    })
    const low = withFactsHash({
      ...model("a"),
      source: "live",
      compat: { thinkingFormat: "other" },
    })
    const merged = mergeSnapshots("deepseek", [
      { provider: "deepseek", source: "pi-ai", version: "hi", observedAt: "2026-12-10T00:00:00.000Z", models: [high] },
      { provider: "deepseek", source: "live", version: "lo", observedAt: "2026-12-10T00:00:00.000Z", models: [low] },
    ])
    expect(merged.models[0]?.compat).toEqual({ thinkingFormat: "deepseek" })
  })

  it("emits catalog and upgrade events", async () => {
    const { bus, source, events } = setup([model("a")])
    const seen: string[] = []
    events.on("llm/catalog-changed", () => seen.push("changed"))
    events.on("llm/catalog-upgraded", () => seen.push("upgraded"))
    await bus.sync("deepseek")
    source.models = [model("a", 200_000)]
    await bus.sync("deepseek")
    expect(seen).toEqual(["changed", "changed", "upgraded"])
  })

  it("lists providers a source can describe without creating state", () => {
    const { bus } = setup([])
    expect(bus.listCatalogProviders()).toEqual([{ provider: "deepseek", displayName: "DeepSeek" }])
    expect(bus.listProviders()).toEqual([])
  })

  it("merges provider display aliases into rows", async () => {
    const { bus } = setup([model("a")])
    await bus.sync("deepseek")
    bus.patchOverlay("deepseek", "a", { alias: "Friendly" })
    expect(bus.listModels("deepseek")[0]?.displayName).toBe("Friendly")
  })

  it("derives a tier badge without rewriting the upstream name", async () => {
    const { bus } = setup([model("a", 100_000, "Muse Ember 1.1 Free")])
    await bus.sync("deepseek")
    const row = bus.listModels("deepseek")[0]
    expect(row?.badge).toEqual({ text: "Free", tone: "success" })
    expect(row?.name).toBe("Muse Ember 1.1 Free")
    expect(row?.displayName).toBe("Muse Ember 1.1 Free")
  })

  it("keeps two curated sources that share one source id", async () => {
    const bus = new LlmCatalogBus(new MemoryCatalogStore())
    const curated = (provider: string, id: string): CatalogSource => ({
      id: "manual",
      supports: (candidate) => candidate === provider,
      listProviders: () => [{ provider, displayName: provider }],
      async snapshot(candidate) {
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider: candidate,
            source: "manual",
            version: `v-${provider}`,
            observedAt: "2026-12-10T00:00:00.000Z",
            providerFacts: { provider, displayName: provider },
            models: [withFactsHash({ ...model(id), provider, source: "manual" })],
          },
        }
      },
    })
    bus.registerSource(curated("zai", "glm-5.4"))
    bus.registerSource(curated("minimax", "MiniMax-M4"))
    bus.manage("zai")
    bus.manage("minimax")

    const results = await bus.syncAll()
    expect(results.map((result) => [result.provider, result.ok])).toEqual([
      ["minimax", true],
      ["zai", true],
    ])
    expect(bus.listModels("zai").map((row) => row.model)).toEqual(["glm-5.4"])
    expect(bus.listModels("minimax").map((row) => row.model)).toEqual(["MiniMax-M4"])
    expect(bus.sources()).toEqual(["manual"])
  })
})
