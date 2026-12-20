// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { apply, inject, PANEL_ID } from "../src/client/index.ts"
import { ChannelPanel, normalizePanelUrl, RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"
import { apply as applyHost, normalizePanelUrl as normalizeHostPanelUrl } from "../src/index.ts"

it("declares the slots service dependency required by its apply function", () => {
  expect(inject).toEqual(["slots"])
})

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


it("accepts only relative paths or credential-free HTTP(S) panel URLs", () => {
  expect(normalizePanelUrl("https://matter.example.test/channels?view=wide")).toBe("https://matter.example.test/channels?view=wide")
  expect(normalizePanelUrl("http://127.0.0.1:17444/channels")).toBe("http://127.0.0.1:17444/channels")
  expect(normalizePanelUrl("javascript:alert(1)")).toBe("/channels")
  expect(normalizePanelUrl("//evil.example/channels")).toBe("/channels")
  expect(normalizePanelUrl("https://user:pass@example.test/channels")).toBe("/channels")
  expect(normalizeHostPanelUrl("data:text/html,hi")).toBe("/channels")
})

it("uses the Host-injected configured URL and allows an explicit panel src override", async () => {
  ; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div"); const root = createRoot(container)
  await act(async () => { root.render(ChannelPanel({ src: "http://127.0.0.1:17444/channels" })) })
  expect(container.querySelector("iframe")?.getAttribute("src")).toBe("http://127.0.0.1:17444/channels")
  await act(async () => { root.unmount() })
  ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "https://matter.example.test/channels" }
  const second = document.createElement("div"); const root2 = createRoot(second)
  await act(async () => { root2.render(ChannelPanel()) })
  expect(second.querySelector("iframe")?.getAttribute("src")).toBe("https://matter.example.test/channels")
  await act(async () => { root2.unmount() })
  delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
})

it("Host injects only a base64 non-secret panel URL into the index table", () => {
  const rows: { kind: "script"; placement: "body"; text: string }[] = []
  const ctx = { on: (_event: string, listener: (table: typeof rows) => void) => listener(rows) }
  applyHost(ctx, { panelUrl: "https://matter.example.test/channels" })
  expect(rows).toHaveLength(1)
  const encoded = /atob\("([^"]+)"\)/.exec(rows[0]!.text)?.[1]
  expect(encoded).toBeDefined()
  expect(JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"))).toEqual({ panelUrl: "https://matter.example.test/channels" })
  expect(rows[0]!.text).not.toContain("matter.example.test")
  expect(rows[0]!.text).not.toMatch(/Bearer |PAT=|channel\.work/i)
})
