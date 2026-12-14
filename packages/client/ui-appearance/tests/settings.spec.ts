import { describe, expect, it } from "vitest"
import { DEFAULT_APPEARANCE_SETTINGS, readAppearanceSettings, normalizeThemeId } from "../src/settings.ts"

describe("appearance settings", () => {
  it("defaults to the DSH theme", () => {
    expect(DEFAULT_APPEARANCE_SETTINGS).toEqual({ theme: "dsh" })
    expect(readAppearanceSettings(undefined)).toEqual({ theme: "dsh" })
  })

  it("keeps valid ids and rejects unsafe shapes", () => {
    expect(normalizeThemeId("opencode:dune")).toBe("opencode:dune")
    expect(normalizeThemeId("../evil")).toBeUndefined()
    expect(normalizeThemeId("<script>")).toBeUndefined()
    expect(normalizeThemeId("x".repeat(65))).toBeUndefined()
  })

  it("falls back when the stored value is invalid", () => {
    expect(readAppearanceSettings({ theme: "bad id" })).toEqual({ theme: "dsh" })
  })
})
