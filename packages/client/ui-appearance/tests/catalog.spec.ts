import { describe, expect, it } from "vitest"
import { DSH_THEME, REQUIRED_THEME_IDS, THEME_FAMILIES, filterThemes, themeFamily } from "../src/catalog.ts"

describe("appearance catalog", () => {
  it("keeps the DSH default first and ships the complete OpenCode set", () => {
    expect(THEME_FAMILIES[0]).toBe(DSH_THEME)
    expect(THEME_FAMILIES.filter((family) => family.collection === "opencode")).toHaveLength(47)
    expect(THEME_FAMILIES).toHaveLength(48)
  })

  it("contains every required id, including Dune", () => {
    for (const id of REQUIRED_THEME_IDS) expect(themeFamily(id)).toBeDefined()
    expect(themeFamily("opencode:dune")?.name).toBe("Dune")
    expect(themeFamily("opencode:dune")?.source?.light.palette.neutral).toBe("#f6ebd2")
  })

  it("filters by name and id", () => {
    expect(filterThemes("dune").map((family) => family.id)).toEqual(["opencode:dune"])
    expect(filterThemes("opencode:nord").map((family) => family.name)).toEqual(["Nord"])
    expect(filterThemes("missing")).toEqual([])
    expect(filterThemes("")).toHaveLength(48)
  })

  it("derives swatches from the vendored palette", () => {
    const dune = themeFamily("opencode:dune")
    expect(dune?.swatches.light).toEqual(["#f6ebd2", "#261e0c", "#825600"])
    expect(dune?.swatches.dark).toEqual(["#1b1811", "#f0e9d6", "#e6b450"])
  })
})
