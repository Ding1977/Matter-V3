import { createElement, type ReactNode } from "react"

/** Global populated by the Host plugin's index injection before the client boots. */
export const RUNTIME_CONFIG_GLOBAL = "__MATTER_UI_AGENT_CHANNEL_CONFIG__"
/** Same-origin relative route used when no explicit Matter HTTP(S) URL is configured. */
export const DEFAULT_PANEL_URL = "/channels"

/** Safely read an iframe URL: only same-origin paths or credential-free http(S) URLs are accepted. */
export function normalizePanelUrl(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_PANEL_URL
  const trimmed = value.trim()
  if (trimmed === "") return DEFAULT_PANEL_URL
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  try {
    const url = new URL(trimmed)
    if ((url.protocol === "https:" || url.protocol === "http:") && url.username === "" && url.password === "") return url.toString()
  } catch {
    // Fall through to the safe default for malformed values.
  }
  return DEFAULT_PANEL_URL
}

/** Read the Host-injected panel URL from the browser global, falling back safely. */
export function configuredPanelUrl(): string {
  const config = (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
  if (config === null || typeof config !== "object") return DEFAULT_PANEL_URL
  return normalizePanelUrl((config as { readonly panelUrl?: unknown }).panelUrl)
}

/**
 * Desktop host shell for the authenticated Agent Channel reference panel.
 * The iframe is served by the configured Matter HTTP(S) host; it contains no
 * truth or stored credentials. PAT entry remains in that panel's sessionStorage.
 */
export function ChannelPanel(props: { readonly src?: string } = {}): ReactNode {
  return createElement("div", { style: { width: "100%", height: "100%", minHeight: "640px", display: "flex", flexDirection: "column" } }, [
    createElement("iframe", {
      key: "frame",
      title: "Agent Channels authenticated reference panel",
      src: normalizePanelUrl(props.src ?? configuredPanelUrl()),
      style: { width: "100%", height: "100%", minHeight: "640px", flex: 1, border: "1px solid var(--border, #bbb)", borderRadius: "8px" },
    }),
  ])
}
