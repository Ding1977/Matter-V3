import { createElement, type ReactNode } from "react"

/**
 * Desktop host shell for the authenticated Agent Channel reference panel.
 * The iframe is served by Matter's same web host at /channels; it contains no
 * truth or stored credentials. PAT entry remains in that panel's sessionStorage.
 */
export function ChannelPanel(): ReactNode {
  return createElement("div", { style: { width: "100%", height: "100%", minHeight: "640px", display: "flex", flexDirection: "column" } }, [
    createElement("iframe", {
      key: "frame",
      title: "Agent Channels authenticated reference panel",
      src: "/channels",
      style: { width: "100%", height: "100%", minHeight: "640px", flex: 1, border: "1px solid var(--border, #bbb)", borderRadius: "8px" },
    }),
  ])
}
