import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { THEME_FAMILIES, filterThemes } from "../src/catalog.ts"
import { createAppearanceStore } from "../src/client/store.ts"
import { createTranslator } from "../src/client/locales.ts"
import { ThemeRow } from "../src/client/ThemeRow.ts"
import { filterFamilies } from "../src/filter.ts"

const t = createTranslator()

describe("appearance theme row", () => {
  it("renders the selected theme and the closed picker control", () => {
    const store = createAppearanceStore("opencode:dune")
    const html = renderToStaticMarkup(createElement(ThemeRow, {
      store,
      families: THEME_FAMILIES,
      setTheme: () => undefined,
      t,
    }))
    expect(html).toContain("Theme")
    expect(html).toContain("Dune")
    expect(html).toContain('aria-haspopup="listbox"')
    expect(html).toContain("dsh-appearance-swatch")
    expect(html).not.toContain("No matching themes")
  })

  it("filters the full catalog and a supplied subset", () => {
    expect(filterThemes("dune").map((family) => family.id)).toEqual(["opencode:dune"])
    expect(filterFamilies(THEME_FAMILIES, "nord").map((family) => family.name)).toEqual(["Nord"])
    expect(filterFamilies(THEME_FAMILIES.slice(0, 2), "nord")).toEqual([])
  })

  it("shows the unavailable copy for a stale selection", () => {
    const store = createAppearanceStore("opencode:removed")
    const html = renderToStaticMarkup(createElement(ThemeRow, {
      store,
      families: THEME_FAMILIES,
      setTheme: () => undefined,
      t,
    }))
    expect(html).toContain("Theme unavailable")
  })
})
