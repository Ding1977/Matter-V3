/**
 * Client plugin: registers the General appearance row and applies the
 * selected OpenCode theme through the official `ctx.theme` override layer.
 *
 * The official theme runtime keeps ownership of `light / dark / system`; this
 * plugin only supplies token pairs for the selected family.
 *
 * @module @matter/ui-appearance/client
 */

import type { ComponentType } from "react"
import { removeBootAppearanceStyles } from "../boot.ts"
import { DSH_THEME, THEME_FAMILIES } from "../catalog.ts"
import { materializeThemeFamily } from "../materialize.ts"
import {
  APPEARANCE_SETTINGS_NAMESPACE,
  APPEARANCE_THEME_FIELD,
  DEFAULT_THEME_ID,
  readAppearanceSettings,
  type AppearanceSettings,
} from "../settings.ts"
import type { ThemeFamily, ThemeTokenOverrides } from "../types.ts"
import { en, zh, createTranslator, type Translate } from "./locales.ts"
import { createAppearanceStore, type AppearanceStore } from "./store.ts"
import { ThemeRow, type ThemeRowProps } from "./ThemeRow.ts"

/** Locale namespace and settings row identity. */
export const SETTINGS_NS = "settings.appearance"

/** Official theme service surface used by this plugin. */
export interface AppearanceThemeService {
  /** Stack one token layer over the official active theme. */
  overrideTokens(source: string, tokens: ThemeTokenOverrides): () => void
}

/** One Host settings snapshot. */
export interface AppearanceConfigSnapshot {
  /** Accepted durable section when loaded. */
  value?: AppearanceSettings
}

/** Host-backed config form used by the row. */
export interface AppearanceConfigForm {
  /** Read the current durable section. */
  getSnapshot(): AppearanceConfigSnapshot
  /** Follow pushed settings changes. */
  subscribe(listener: () => void): () => void
  /** Write one field. */
  set(field: string, value: unknown): boolean | Promise<boolean>
}

/** Minimal slot registry surface. */
export interface AppearanceSlots {
  /** Wait for the target slot before registering. */
  inject(name: "settings.general.item", callback: () => unknown): void
  /** Register the theme row. */
  register(definition: {
    readonly name: "settings.general.item"
    readonly id: "appearance-theme"
    readonly order: number
    readonly inject: () => ThemeRowProps
  }, component: ComponentType<ThemeRowProps>): unknown
}

/** Locale service surface. */
export interface AppearanceLocale {
  /** Bind one namespace. */
  bind(namespace: typeof SETTINGS_NS): Translate
  /** Register fallback dictionaries. */
  register?(namespace: typeof SETTINGS_NS, dictionaries: { readonly zh: Readonly<Record<string, string>>; readonly en: Readonly<Record<string, string>> }): void
}

/** Minimal client context. */
export interface AppearanceClientContext {
  /** Slot registry. */
  readonly slots: AppearanceSlots
  /** Locale service. */
  readonly locale?: AppearanceLocale
  /** Host settings forms. */
  readonly configForms?: { get<T>(namespace: string): AppearanceConfigForm }
  /** Official theme runtime. */
  readonly theme?: AppearanceThemeService
  /** Run a disposer with the plugin fiber. */
  effect?(listener: () => () => void): void
}

/** Plugin services required before apply runs. */
export const inject = ["slots", "locale", "configForms", "theme"] as const

/** Host settings where no form is mounted (tests and previews). */
function memoryForm(initial: AppearanceSettings): AppearanceConfigForm {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => ({ value }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (field, next) => {
      if (field !== APPEARANCE_THEME_FIELD || typeof next !== "string") return false
      value = readAppearanceSettings({ theme: next })
      for (const listener of listeners) listener()
      return true
    },
  }
}

/** Resolve the selected family, falling back to the DSH default. */
function resolveFamily(id: string, families: readonly ThemeFamily[]): ThemeFamily {
  return families.find((family) => family.id === id)
    ?? families.find((family) => family.id === DEFAULT_THEME_ID)
    ?? DSH_THEME
}

/**
 * Register the appearance row and apply the selected theme.
 * @param ctx - client plugin context.
 * @param options - optional family catalog override for tests.
 */
export function apply(ctx: AppearanceClientContext, options: { readonly families?: readonly ThemeFamily[] } = {}): void {
  const families = Array.isArray(options.families) ? options.families : THEME_FAMILIES
  ctx.locale?.register?.(SETTINGS_NS, { zh, en })
  const t = ctx.locale?.bind(SETTINGS_NS) ?? createTranslator()
  const host = ctx.configForms?.get<AppearanceSettings>(APPEARANCE_SETTINGS_NAMESPACE) ?? memoryForm({ theme: DEFAULT_THEME_ID })
  const store: AppearanceStore = createAppearanceStore(readAppearanceSettings(host.getSnapshot().value).theme)
  let disposeLayer: (() => void) | undefined
  let appliedTheme: string | undefined

  const applyTheme = (requested: string): void => {
    const family = resolveFamily(requested, families)
    if (appliedTheme === family.id) return
    appliedTheme = family.id
    disposeLayer?.()
    disposeLayer = undefined
    if (typeof document !== "undefined") document.documentElement.dataset.uiAppearanceTheme = family.id
    if (family.id === DEFAULT_THEME_ID) {
      if (typeof document !== "undefined") removeBootAppearanceStyles(document)
      return
    }
    // Without the official theme service, keep the Host's first-paint style.
    if (ctx.theme === undefined) return
    const tokens = materializeThemeFamily(family)
    if (Object.keys(tokens).length > 0) disposeLayer = ctx.theme.overrideTokens("ui-appearance", tokens)
    if (typeof document !== "undefined") removeBootAppearanceStyles(document)
  }

  const adopt = (): void => {
    const next = readAppearanceSettings(host.getSnapshot().value).theme
    store.set(next)
    applyTheme(next)
  }

  const setTheme = (themeId: string): void => {
    const family = themeFamilyFrom(families, themeId)
    const next = family?.id ?? DEFAULT_THEME_ID
    store.set(next)
    applyTheme(next)
    const write = host.set(APPEARANCE_THEME_FIELD, next)
    if (write === false) adopt()
    else if (typeof (write as Promise<boolean>).then === "function") {
      void (write as Promise<boolean>).then((accepted) => { if (!accepted) adopt() }).catch(() => { adopt() })
    }
  }

  store.set(readAppearanceSettings(host.getSnapshot().value).theme)
  applyTheme(store.getSnapshot())
  ctx.effect?.(() => host.subscribe(adopt))
  ctx.effect?.(() => () => { disposeLayer?.() })

  ctx.slots.inject("settings.general.item", () => {
    const dispose = ctx.slots.register({
      name: "settings.general.item",
      id: "appearance-theme",
      order: 12,
      inject: () => ({ store, families, setTheme, t }),
    }, ThemeRow)
    if (typeof dispose === "function") ctx.effect?.(() => () => { dispose() })
  })
}

/** Resolve a catalog family without throwing on unknown ids. */
function themeFamilyFrom(families: readonly ThemeFamily[], id: string): ThemeFamily | undefined {
  return families.find((family) => family.id === id)
}

export type { ThemeRowProps } from "./ThemeRow.ts"
