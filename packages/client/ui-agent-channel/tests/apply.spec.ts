// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { apply, PANEL_ID } from "../src/client/index.ts"
import { ChannelPanel } from "../src/client/ChannelPanel.tsx"

it("registers central panel and sidebar entry with the same id", () => {
  const main: unknown[] = []; const side: unknown[] = []
  const ctx = { slots: { inject: (_name: string, fn: () => unknown) => fn(), register: (spec: { key?: string; id?: string }) => { (spec.key ? main : side).push(spec); return () => {} } } }
  apply(ctx)
  expect(main).toEqual([{ name: "main", key: PANEL_ID }])
  expect(side[0]).toMatchObject({ name: "sidebar.panellist", id: PANEL_ID, order: 6 })
})

it("renders an iframe pointing to the same-origin authenticated reference panel without secrets", async () => {
  ; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div"); const root = createRoot(container)
  await act(async () => { root.render(ChannelPanel()) })
  const frame = container.querySelector("iframe")
  expect(frame?.getAttribute("src")).toBe("/channels")
  expect(frame?.getAttribute("title")).toContain("Agent Channels")
  expect(container.innerHTML).not.toMatch(/Bearer |PAT=|token=/)
  await act(async () => { root.unmount() })
})
