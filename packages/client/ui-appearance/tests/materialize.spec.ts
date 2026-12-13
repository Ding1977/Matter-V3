import { describe, expect, it } from "vitest"
import { THEME_FAMILIES, themeFamily } from "../src/catalog.ts"
import { materializeOpenCodeTheme, materializeThemeFamily } from "../src/materialize.ts"
import { EXPECTED_SHELL_TOKENS } from "./expected-shell-tokens.ts"

const CORE = [
  "--dsw-alias-bg-base",
  "--dsw-alias-bg-layer-1",
  "--dsw-alias-label-primary",
  "--dsw-alias-label-secondary",
  "--dsw-alias-border-l2",
  "--dsw-alias-brand-primary-new-colorprimary-new-color",
  "--dsw-alias-state-success-primary",
  "--dsw-alias-state-error-primary",
  "--dsw-alias-code-diff-added",
  "--shiki-token-keyword",
  "--shiki-token-string",
] as const

describe("OpenCode token bridge", () => {
  it("returns no overrides for the DSH default", () => {
    expect(materializeThemeFamily(THEME_FAMILIES[0]!)).toEqual({})
  })

  it("materializes Dune into paired DSH tokens", () => {
    const dune = themeFamily("opencode:dune")!
    const tokens = materializeOpenCodeTheme(dune.source!)
    for (const name of CORE) {
      expect(tokens[name], name).toBeDefined()
      expect(tokens[name]!.light.length).toBeGreaterThan(0)
      expect(tokens[name]!.dark.length).toBeGreaterThan(0)
    }
    expect(tokens["--dsw-alias-bg-base"]).toEqual({ light: "#f6ebd2", dark: "#1b1811" })
    expect(tokens["--dsw-alias-label-primary"]).toEqual({ light: "#261e0c", dark: "#f0e9d6" })
    // Upstream DSH 0.3.0 only ships the duplicated spelling; keep it verbatim.
    expect(tokens["--dsw-alias-brand-primary-new-colorprimary-new-color"]).toEqual({ light: "#825600", dark: "#e6b450" })
  })

  it("keeps every value inside a safe CSS color grammar", () => {
    for (const family of THEME_FAMILIES) {
      if (family.source === undefined) continue
      const tokens = materializeThemeFamily(family)
      for (const [name, pair] of Object.entries(tokens)) {
        for (const value of [pair.light, pair.dark]) {
          expect(name).toMatch(/^--[a-z0-9-]+$/)
          expect(value.length).toBeLessThanOrEqual(240)
          expect(value).not.toMatch(/url\s*\(|var\s*\(|;|\}|\{|<|>/iu)
          expect(value).toMatch(/^(?:#|rgb|hsl|oklab|oklch|color-mix\(|transparent$)/u)
        }
      }
    }
  })

  it("keeps the sidebar glass translucent instead of flattening it", () => {
    const dune = themeFamily("opencode:dune")!
    const tokens = materializeOpenCodeTheme(dune.source!)
    for (const name of [
      "--dsw-specific-sidebar-tint",
      "--dsw-specific-sidebar-glass-fill",
      "--dsw-specific-sidebar-glass-hover",
      "--dsw-specific-sidebar-wash-top",
      "--dsw-specific-sidebar-wash-bottom",
    ]) {
      expect(tokens[name]?.light, name).toContain("transparent")
      expect(tokens[name]?.dark, name).toContain("transparent")
    }
    expect(tokens["--dsw-specific-sidebar-tint"]?.light).toContain("40%")
    expect(tokens["--dsw-specific-sidebar-tint"]?.dark).toContain("50%")
  })

  it("covers every shell semantic token declared by DSH 0.3.0", () => {
    const dune = themeFamily("opencode:dune")!
    const tokens = materializeOpenCodeTheme(dune.source!)
    const missing = EXPECTED_SHELL_TOKENS.filter((name) => tokens[name] === undefined)
    expect(missing).toEqual([])
  })

  it("covers the sidebar glass and menu-icon tokens added by the shell", () => {
    const dune = themeFamily("opencode:dune")!
    const tokens = materializeOpenCodeTheme(dune.source!)
    for (const name of [
      "--dsw-alias-menu-icon",
      "--dsw-alias-brand-primary-new-colorprimary-new-color",
      "--dsw-specific-sidebar-tint",
      "--dsw-specific-sidebar-glass-fill",
      "--dsw-specific-sidebar-glass-hover",
      "--dsw-specific-sidebar-glass-collapsed-fill",
      "--dsw-specific-sidebar-glass-collapsed-hover",
      "--dsw-specific-sidebar-wash-top",
      "--dsw-specific-sidebar-wash-bottom",
      "--dsw-specific-sidebar-wash-top-clear",
      "--dsw-specific-sidebar-wash-bottom-clear",
    ]) {
      expect(tokens[name], name).toBeDefined()
    }
  })

  it("rebuilds static scales and applies literal alias patches", () => {
    const dune = themeFamily("opencode:dune")!
    const tokens = materializeOpenCodeTheme(dune.source!)
    expect(tokens["--dsw-static-neutral-bluish-00"]?.light).toBe("#f6ebd2")
    expect(tokens["--dsw-static-deepseek-500"]?.light).toContain("color-mix")
    expect(tokens["--dsw-alias-bg-presentation-stage"]).toEqual({ light: "#000000", dark: "#000000" })
    expect(tokens["--dsw-alias-label-on-color"]).toEqual({ light: "#ffffff", dark: "#ffffff" })
    expect(tokens["--dsw-alias-border-l2"]?.light).toContain("transparent")
  })
})
