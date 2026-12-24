/**
 * Browser entry for the model gateway panel: registers the central `main`
 * panel, its `sidebar.panellist` entry and the bilingual copy dictionary.
 *
 * @module @matter/ui-gateway/client
 */

import { createElement, type ReactNode } from "react"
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

function GatewayIcon(props: { size?: number; active?: boolean }): ReactNode {
  const size = props.size ?? 18
  return createElement("svg", {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    focusable: false,
  }, [
    createElement("rect", { key: "top", x: 3.5, y: 4.5, width: 17, height: 5.5, rx: 1.8 }),
    createElement("rect", { key: "bottom", x: 3.5, y: 14, width: 17, height: 5.5, rx: 1.8 }),
    createElement("path", { key: "dots", d: "M7 7.2h.01M7 16.7h.01" }),
    createElement("path", { key: "lines", d: "M11 7.2h6M11 16.7h6" }),
  ])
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
