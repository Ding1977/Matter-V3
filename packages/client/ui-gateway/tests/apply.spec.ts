import { describe, expect, it } from "vitest"
import { apply, inject, NS, PANEL_ID, PANEL_ORDER } from "../src/client/index.ts"

describe("ui-gateway client apply", () => {
  it("declares slots and locale dependencies", () => {
    expect(inject).toEqual(["slots", "locale"])
  })

  it("registers the locale dictionary, central panel and sidebar entry", () => {
    const main: unknown[] = []
    const sidebar: unknown[] = []
    const locales: { namespace: string; keys: string[] }[] = []
    const effects: string[] = []
    const ctx = {
      effect: (fn: () => unknown, label?: string) => {
        effects.push(label ?? "")
        fn()
      },
      locale: {
        register: (namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }) => {
          locales.push({ namespace, keys: Object.keys(dictionaries.zh) })
          return () => undefined
        },
        bind: () => (key: string) => key === "panel_title" ? "Model Gateway" : key,
      },
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (spec: { key?: string; id?: string; order?: number; label?: () => string; locale?: string }, component: unknown) => {
          if (spec.key !== undefined) main.push({ ...spec, component })
          else sidebar.push({ ...spec, component })
          return () => undefined
        },
      },
    }
    apply(ctx)
    expect(locales).toHaveLength(1)
    expect(locales[0]?.namespace).toBe(NS)
    expect(locales[0]?.keys).toContain("panel_title")
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ name: "main", key: PANEL_ID, locale: NS })
    expect(typeof (main[0] as { component?: unknown }).component).toBe("function")
    expect(sidebar).toHaveLength(1)
    const side = sidebar[0] as { name?: string; id?: string; order?: number; label?: () => string; locale?: string }
    expect(side).toMatchObject({ name: "sidebar.panellist", id: PANEL_ID, order: PANEL_ORDER, locale: NS })
    expect(side.label?.()).toBe("Model Gateway")
    expect(PANEL_ORDER).toBe(20)
    expect(effects).toEqual([
      "ui-gateway: locale dictionaries",
      "ui-gateway: main panel",
      "ui-gateway: sidebar entry",
    ])
  })

  it("falls back to the built-in translator without a locale service", () => {
    const registered: string[] = []
    apply({
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (spec: { id?: string; label?: () => string }, _component: unknown) => {
          if (spec.id !== undefined) registered.push(spec.label?.() ?? "")
          return () => undefined
        },
      },
    })
    expect(registered).toEqual(["模型网关"])
  })
})
