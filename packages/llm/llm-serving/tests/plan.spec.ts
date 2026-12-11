import { describe, expect, it } from "vitest"
import { applyServingPlan, planServing, type ServingModel } from "../src/plan.ts"

const models: ServingModel[] = [
  { model: "a", status: "known", inCatalog: true, hidden: false, blocked: false },
  { model: "b", status: "known", inCatalog: true, hidden: true, blocked: false },
  { model: "c", status: "known", inCatalog: true, hidden: false, blocked: true },
  { model: "d", status: "new", inCatalog: true, hidden: false, blocked: false },
  { model: "e", status: "gone", inCatalog: false, hidden: false, blocked: false },
]

describe("serving plan", () => {
  it("serves the whole catalog in all mode", () => {
    const plan = planServing({ providerEnabled: true, mode: "all", models })
    expect(plan.catalogIds).toEqual(["a", "b", "c", "d"])
    expect(plan.servedIds).toEqual(["a", "b", "d"])
    expect(plan.selectableIds).toEqual(["a"])
  })

  it("uses the allowlist in subset mode", () => {
    const plan = planServing({ providerEnabled: true, mode: "subset", allowlist: ["a", "e"], models })
    expect(plan.catalogIds).toEqual(["a", "b", "c", "d"])
    expect(plan.servedIds).toEqual(["a"])
  })

  it("keeps served but empties selectable when the provider is disabled", () => {
    const plan = planServing({ providerEnabled: false, mode: "all", models })
    expect(plan.servedIds).toEqual(["a", "b", "d"])
    expect(plan.selectableIds).toEqual([])
  })

  it("separates blocked from hidden", () => {
    const plan = planServing({ providerEnabled: true, mode: "all", models })
    expect(plan.blockedIds).toEqual(["c"])
    expect(plan.hiddenIds).toEqual(["b"])
    expect(plan.servedIds).not.toContain("c")
    expect(plan.servedIds).toContain("b")
  })

  it("applies the plan to rows", () => {
    const plan = planServing({ providerEnabled: true, mode: "all", models })
    const rows = applyServingPlan(models, plan)
    expect(rows.find((row) => row.model === "b")?.served).toBe(true)
    expect(rows.find((row) => row.model === "b")?.selectable).toBe(false)
    expect(rows.find((row) => row.model === "c")?.served).toBe(false)
  })
})
