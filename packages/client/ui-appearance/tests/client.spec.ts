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

function createRig(initial: string, options: { readonly withTheme?: boolean } = {}) {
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
  let registrationDisposed = false
  const effects: (() => void)[] = []
  const ctx: AppearanceClientContext = {
    slots: {
      inject(_name, callback) { callback() },
      register(definition, nextComponent) {
        registration = definition
        component = nextComponent
        return () => { registrationDisposed = true }
      },
    },
    configForms: { get: () => host.form },
    ...(options.withTheme === false ? {} : { theme }),
    effect: (listener) => {
      const dispose = listener()
      if (typeof dispose === "function") effects.push(dispose)
    },
  }
  apply(ctx, { families: THEME_FAMILIES })
  return { host, overrides, disposed, registration: registration!, component, ctx, effects, isRegistrationDisposed: () => registrationDisposed }
}

describe("appearance client plugin", () => {
  it("registers the General row and applies nothing for the DSH default", () => {
    const rig = createRig("dsh")
    expect(rig.component).toBeDefined()
    expect(rig.registration.inject().families).toHaveLength(48)
    expect(rig.overrides).toEqual([])
  })

  it("applies the stored theme at startup", () => {
    const rig = createRig("opencode:dune")
    expect(rig.overrides).toHaveLength(1)
    expect(rig.overrides[0]?.source).toBe("ui-appearance")
    expect(rig.overrides[0]?.tokens["--dsw-alias-bg-base"]).toEqual({ light: "#f6ebd2", dark: "#1b1811" })
  })

  it("writes selection, applies tokens, and restores dsh by disposing the layer", () => {
    const rig = createRig("dsh")
    const injected = rig.registration.inject()
    injected.setTheme("opencode:dune")
    expect(rig.host.writes).toEqual([{ field: APPEARANCE_THEME_FIELD, value: "opencode:dune" }])
    expect(rig.overrides).toHaveLength(1)
    injected.setTheme("dsh")
    expect(rig.disposed).toEqual(["ui-appearance"])
    expect(rig.overrides).toHaveLength(1)
    expect(rig.host.writes.at(-1)).toEqual({ field: APPEARANCE_THEME_FIELD, value: "dsh" })
  })

  it("disposes the layer and row registration", () => {
    const rig = createRig("opencode:dune")
    for (const dispose of rig.effects) dispose()
    expect(rig.disposed).toEqual(["ui-appearance"])
    expect(rig.isRegistrationDisposed()).toBe(true)
  })

  it("keeps the boot style when the official theme service is absent", async () => {
    const { JSDOM } = await import("jsdom")
    const dom = new JSDOM(`<style>/*ui-appearance:boot*/body{--dsw-alias-bg-base:#f6ebd2}</style>`)
    const original = globalThis.document
    Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true })
    try {
      createRig("opencode:dune", { withTheme: false })
      expect(dom.window.document.querySelectorAll("style")).toHaveLength(1)
    } finally {
      Object.defineProperty(globalThis, "document", { value: original, configurable: true })
    }
  })

  it("adopts pushed Host changes", () => {
    const rig = createRig("dsh")
    rig.registration.inject()
    rig.host.publish("opencode:nord")
    // The startup layer is absent; the pushed change applies Nord.
    expect(rig.overrides.at(-1)?.tokens["--dsw-alias-bg-base"]).toBeDefined()
  })

  it("uses the appearance namespace and settings field", () => {
    expect(APPEARANCE_SETTINGS_NAMESPACE).toBe("ui-appearance")
    expect(APPEARANCE_THEME_FIELD).toBe("theme")
  })
})
