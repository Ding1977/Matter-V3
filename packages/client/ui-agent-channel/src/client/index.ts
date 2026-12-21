import { createElement, type ReactNode } from "react"
import { ChannelPanel } from "./ChannelPanel.tsx"
import { defaultTranslate, NS, registerChannelCopy, type UiTranslate } from "./ui-copy.ts"

export const PANEL_ID = "agent-channels"
export const PANEL_ORDER = 6
/** Cordis must provide the slot registry before this browser plugin applies. */
export const inject = ["slots", "locale"] as const

function ChannelIcon(props: { size?: number; active?: boolean }): ReactNode {
  const size = props.size ?? 18
  return createElement("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, "aria-hidden": true, focusable: false }, [
    createElement("path", { key: "bubble", d: "M4 5h16v11H9l-5 4V5Z" }),
    createElement("path", { key: "lines", d: "M8 9h8M8 12h5" }),
  ])
}

/** Register the Agent Channels panel and its sidebar entry using DSH client slots. */
export function apply(ctx: any): void {
  // The locale registration returns its own disposer; returning it from effect releases the namespace when the plugin unloads.
  ctx.effect(() => registerChannelCopy(ctx), "ui-agent-channel: locale dictionary")
  const bound: UiTranslate | undefined = typeof ctx.locale?.bind === "function" ? ctx.locale.bind(NS) : undefined
  const t: UiTranslate = (key, vars) => (bound !== undefined ? bound(key, vars) : defaultTranslate(key, vars))
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, ChannelPanel))
  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: PANEL_ORDER, label: () => t("Agent Channels"), locale: NS }, ChannelIcon))
}
