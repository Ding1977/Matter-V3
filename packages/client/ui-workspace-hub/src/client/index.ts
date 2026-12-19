/**
 * Browser entry for the Home panel. The package host half is inert; all
 * registrations here use DSH's declared Client contracts: main, sidebar
 * panellist, locale and shortcuts. Optional Forge/jobs data is read only when
 * those packages are present.
 */

import { createElement, type ReactNode } from "react"
import { HomePage, SessionCard, SessionCardMetrics } from "./HomePage.tsx"
import { dictionaryFor, NS, translate } from "./locales.ts"
import { createRuntime } from "./runtime.ts"

/** Shared by the sidebar entry and the central page. */
export const PANEL_ID = "workspace-hub"
/** Global command that opens Home from any ordinary page. */
export const SHORTCUT_ID = "workspace-hub.toggle"
/** Sidebar placement: after Plugins, before Automations. */
export const PANEL_ORDER = 5

export const inject = [
  "slots", "locale", "layout", "shortcuts", "sessions", "uiSession", "uiSession.sessionStatus",
  "uiWorkspace", "remote", "contextMenus", "workspaces",
]

function message(ctx: any, key: "nav.title" | "shortcut.openLabel"): string {
  return translate(dictionaryFor(ctx.locale.getSnapshot().active), key)
}

function HomeIcon(props: { size?: number; active?: boolean }): ReactNode {
  const size = props.size ?? 18
  return createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 18 18",
      fill: "none",
      "aria-hidden": true,
      focusable: false,
      "data-workspace-hub-icon": props.active === true ? "active" : "default",
    },
    createElement("path", {
      key: "roof",
      d: "M2.7 8.2 9 3l6.3 5.2v5.6a1 1 0 0 1-1 1H3.7a1 1 0 0 1-1-1Z",
      stroke: "currentColor",
      strokeWidth: 1.35,
      strokeLinejoin: "round",
    }),
    createElement("path", {
      key: "door",
      d: "M7 14.8v-4h4v4",
      stroke: "currentColor",
      strokeWidth: 1.35,
      strokeLinejoin: "round",
    }),
  )
}

function shortcutBinding(code: "KeyH" | "KeyL"): { code: string; modifiers: string[] } {
  return { code, modifiers: ["primary", "shift"] }
}

/**
 * Register the Home page, its sidebar entry and the global toggle.
 * @param ctx - Client root context.
 */
export function apply(ctx: any): void {
  ctx.effect(() => ctx.locale.register(NS, {
    zh: dictionaryFor("zh"),
    en: dictionaryFor("en"),
  }), "ui-workspace-hub: dictionaries")
  const runtime = createRuntime(ctx)

  ctx.effect(() => ctx.shortcuts.register({
    id: SHORTCUT_ID,
    label: () => message(ctx, "shortcut.openLabel"),
    aliases: ["home", "主页", "workspace hub"],
    defaults: {
      // ⇧⌘H / Ctrl+Shift+H is the human-sized Home mnemonic on desktop macOS
      // and Windows. DSH reserves primary+H for browser/Linux profiles, so
      // those use primary+shift+L; every default stays two-modifier.
      "desktop:macos": shortcutBinding("KeyH"),
      "desktop:windows": shortcutBinding("KeyH"),
      "desktop:linux": shortcutBinding("KeyL"),
      "web:macos": shortcutBinding("KeyL"),
      "web:windows": shortcutBinding("KeyL"),
    },
    regions: ["page", "editable"],
    modals: [],
    resolve: (context: { readonly modal: string | null; readonly region: string }) => {
      // macOS/Windows desktop bindings bypass the registry's region/modal
      // gate. Resolve must preserve terminal and modal ownership explicitly.
      if (context.modal !== null || context.region === "terminal") return { status: "pass" } as const
      const current = ctx.layout.panelInfo.getSnapshot().activePanelId as string | null
      const target = current === PANEL_ID ? null : PANEL_ID
      return { status: "handled", run: () => { ctx.layout.selectPanel(target) } } as const
    },
  }), "ui-workspace-hub: toggle shortcut")

  ctx.slots.inject("main", () => ctx.slots.register({
    name: "main",
    key: PANEL_ID,
    locale: NS,
    children: {
      "workspaceHub.session.card": { kind: "list", scope: "root" },
    },
    inject: () => ({ runtime }),
  }, HomePage))

  // The card and its metrics are real child slots, so future contributions can
  // compose into each card without replacing the Home page or its rows.
  ctx.slots.inject("workspaceHub.session.card", () => ctx.slots.register({
    name: "workspaceHub.session.card",
    id: "base",
    locale: NS,
    children: {
      "workspaceHub.session.card.metrics": { kind: "list", scope: "root" },
    },
  }, SessionCard))
  ctx.slots.inject("workspaceHub.session.card.metrics", () => ctx.slots.register({
    name: "workspaceHub.session.card.metrics",
    id: "official-stats",
    locale: NS,
  }, SessionCardMetrics))

  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist",
    id: PANEL_ID,
    order: PANEL_ORDER,
    label: () => message(ctx, "nav.title"),
    locale: NS,
  }, HomeIcon))
}
