import { describe, expect, it } from "vitest"
import { JSDOM } from "jsdom"
import { BOOT_STYLE_MARKER, bootAppearanceInjections, removeBootAppearanceStyles, type AppearanceIndexInjection } from "../src/boot.ts"
import { apply, type AppearanceHostContext } from "../src/host.ts"

describe("appearance boot rows", () => {
  it("injects the selected theme for both schemes", () => {
    const rows = bootAppearanceInjections("opencode:dune")
    expect(rows).toHaveLength(2)
    const style = rows.find((row) => row.kind === "style")
    expect(style?.text).toContain(BOOT_STYLE_MARKER)
    expect(style?.text).toContain("--dsw-alias-bg-base:#f6ebd2")
    expect(style?.text).toContain("body[data-ds-dark-theme]")
    expect(style?.text).toContain("--dsw-alias-bg-base:#1b1811")
    expect(rows.at(-1)?.kind).toBe("script")
    expect(rows.at(-1)?.text).toContain("opencode:dune")
  })

  it("emits only the identity script for dsh", () => {
    const rows = bootAppearanceInjections("dsh")
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe("script")
    expect(rows[0]?.text).toContain("dsh")
  })

  it("pins the browser tab title to Matter v3", () => {
    const rows = bootAppearanceInjections("dsh")
    const script = rows.find((row) => row.kind === "script")?.text ?? ""
    const dom = new JSDOM(`<html><head><title>DeepSeek Harness</title></head><body></body></html>`, { runScripts: "outside-only" })
    dom.window.eval(script)
    expect(dom.window.document.title).toBe("Matter v3")
    dom.window.document.title = "Session — DeepSeek Harness"
    expect(dom.window.document.title).toBe("Matter v3")
  })

  it("falls back to dsh for unknown ids and caches rows", () => {
    expect(bootAppearanceInjections("not-a-theme")).toBe(bootAppearanceInjections("dsh"))
    expect(bootAppearanceInjections("opencode:dune")).toBe(bootAppearanceInjections("opencode:dune"))
  })

  it("does not emit CSS-breaking values", () => {
    for (const family of ["opencode:dune", "opencode:oc-2", "opencode:nord"]) {
      for (const row of bootAppearanceInjections(family)) {
        expect(row.text).not.toContain("</style")
        expect(row.text).not.toContain("url(")
      }
    }
  })

  it("removes only the boot-owned style when the live layer takes over", () => {
    const dom = new JSDOM(`<style>${BOOT_STYLE_MARKER}body{--dsw-alias-bg-base:#f6ebd2}</style><style>body{color:red}</style>`)
    removeBootAppearanceStyles(dom.window.document)
    expect(dom.window.document.querySelectorAll("style")).toHaveLength(1)
    expect(dom.window.document.querySelector("style")?.textContent).toBe("body{color:red}")
  })

  it("registers the settings namespace and appends index rows", () => {
    let configured = 0
    let listener: ((table: AppearanceIndexInjection[]) => void) | undefined
    const ctx: AppearanceHostContext = {
      fiber: {},
      inject: (_services, callback) => {
        callback({
          settings: { configure: () => { configured += 1 } },
        })
      },
      on: (event, next) => {
        expect(event).toBe("webserver/index-inject")
        listener = next
      },
    }
    apply(ctx, { theme: { get: () => "opencode:dune" } })
    expect(configured).toBe(1)
    const table: AppearanceIndexInjection[] = []
    listener?.(table)
    expect(table.some((row) => row.kind === "style" && row.text.includes("--dsw-alias-bg-base"))).toBe(true)
    expect(table.at(-1)?.kind).toBe("script")
  })
})
