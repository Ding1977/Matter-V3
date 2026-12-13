import { describe, expect, it } from "vitest"
import { THEME_FAMILIES } from "../src/catalog.ts"
import { APPEARANCE_SETTINGS_NAMESPACE, APPEARANCE_THEME_FIELD } from "../src/settings.ts"
import type { ThemeTokenOverrides } from "../src/types.ts"
import {
  apply,
  type AppearanceConfigForm,
  type AppearanceConfigSnapshot,
  type AppearanceClientContext,
  type AppearanceThemeService,
  type ThemeRowProps,
} from "../src/client/index.ts"

function createHost(initial: string) {
  let value: AppearanceConfigSnapshot["value"] = { theme: initial }
  const listeners = new Set<() => void>()
  const writes: { field: string; value: unknown }[] = []
  const form: AppearanceConfigForm = {
    getSnapshot: () => ({ value }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (field, next) => {
      writes.push({ field, value: next })
      if (typeof next === "string") value = { theme: next }
      for (const listener of listeners) listener()
      return true
    },
  }
  return {
    form,
    writes,
    publish(theme: string) {
      value = { theme }
      for (const listener of listeners) listener()
    },
  }
}

function createRig(initial: string) {
  const host = createHost(initial)
  const overrides: { source: string; tokens: ThemeTokenOverrides }[] = []
  const disposed: string[] = []
  const theme: AppearanceThemeService = {
    overrideTokens(source, tokens) {
      overrides.push({ source, tokens })
      return () => { disposed.push(source) }
    },
  }
  let registration: { readonly inject: () => ThemeRowProps } | undefined
  let component: unknown
  const ctx: AppearanceClientContext = {
    slots: {
      inject(_name, callback) { callback() },
      register(definition, nextComponent) {
        registration = definition
        component = nextComponent
        return {}
      },
    },
    configForms: { get: () => host.form },
    theme,
    effect: (listener) => { listener() },
  }
  apply(ctx, { families: THEME_FAMILIES })
  return { host, overrides, disposed, registration: registration!, component, ctx }
}

describe("appearance client plugin", () => {
  it("registers the General row and applies nothing for the DSH default", () => {
    const rig = createRig("dsh")
    expect(rig.component).toBeDefined()
    expect(rig.registration.inject().families).toHaveLength(9)
    expect(rig.overrides).toEqual([])
  })

  it("applies the stored theme at startup", () => {
    const rig = createRig("opencode:dune")
    expect(rig.overrides).toHaveLength(1)
    expect(rig.overrides[0]?.source).toBe("matter-appearance")
    expect(rig.overrides[0]?.tokens["--dsw-alias-bg-base"]).toEqual({ light: "#f6ebd2", dark: "#1b1811" })
  })

  it("writes selection, applies tokens, and restores dsh by disposing the layer", () => {
    const rig = createRig("dsh")
    const injected = rig.registration.inject()
    injected.setTheme("opencode:dune")
    expect(rig.host.writes).toEqual([{ field: APPEARANCE_THEME_FIELD, value: "opencode:dune" }])
    expect(rig.overrides).toHaveLength(1)
    injected.setTheme("dsh")
    expect(rig.disposed).toEqual(["matter-appearance"])
    expect(rig.overrides).toHaveLength(1)
    expect(rig.host.writes.at(-1)).toEqual({ field: APPEARANCE_THEME_FIELD, value: "dsh" })
  })

  it("adopts pushed Host changes", () => {
    const rig = createRig("dsh")
    rig.registration.inject()
    rig.host.publish("opencode:nord")
    // The startup layer is absent; the pushed change applies Nord.
    expect(rig.overrides.at(-1)?.tokens["--dsw-alias-bg-base"]).toBeDefined()
  })

  it("uses the appearance namespace and settings field", () => {
    expect(APPEARANCE_SETTINGS_NAMESPACE).toBe("matter-appearance")
    expect(APPEARANCE_THEME_FIELD).toBe("theme")
  })
})
