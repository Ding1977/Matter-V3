/**
 * Browser entry for the model gateway panel: registers the central `main`
 * panel, its `sidebar.panellist` entry and the bilingual copy dictionary.
 *
 * @module @matter/ui-gateway/client
 */

import { createElement, type ReactNode } from "react"
import { IconApiOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { GatewayPanel } from "./GatewayPanel.tsx"
import { NS, createTranslator, en, zh } from "./locale.ts"
import type { Translate } from "./view-model.ts"

export { GatewayPanel, type GatewayPanelProps } from "./GatewayPanel.tsx"
export * from "./locale.ts"
export * from "./view-model.ts"
export { NS }

/** Central panel key shared by `main` and `sidebar.panellist`. */
export const PANEL_ID = "matter-gateway"
/** Sidebar order: after Matter members/teams entries. */
export const PANEL_ORDER = 20
/** Cordis must provide the slot and locale registries before this browser plugin applies. */
export const inject = ["slots", "locale"] as const

/** Sidebar glyph: the DSH product API icon, sized by the slot. */
function GatewayIcon(props: { size?: number; active?: boolean }): ReactNode {
  return createElement(IconApiOutlineRegular, { size: props.size ?? 18 })
}

/**
 * Register the model gateway panel and its sidebar entry using DSH client slots.
 * @param ctx - client plugin context with `slots` and `locale`.
 */
export function apply(ctx: any): void {
  if (typeof ctx.locale?.register === "function") {
    const register = (): unknown => ctx.locale.register(NS, { zh, en })
    if (typeof ctx.effect === "function") ctx.effect(register, "ui-gateway: locale dictionaries")
    else register()
  }
  const t: Translate = typeof ctx.locale?.bind === "function" ? ctx.locale.bind(NS) : createTranslator()
  const Panel = function GatewayPanelSlot(): ReactNode {
    return createElement(GatewayPanel, { t })
  }
  const registerMain = (): unknown => ctx.slots.inject("main", () => ctx.slots.register({
    name: "main",
    key: PANEL_ID,
    locale: NS,
  }, Panel))
  const registerSidebar = (): unknown => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist",
    id: PANEL_ID,
    order: PANEL_ORDER,
    label: () => t("panel_title"),
    locale: NS,
  }, GatewayIcon))
  if (typeof ctx.effect === "function") {
    ctx.effect(registerMain, "ui-gateway: main panel")
    ctx.effect(registerSidebar, "ui-gateway: sidebar entry")
  } else {
    registerMain()
    registerSidebar()
  }
}
