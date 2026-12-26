// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { DetailPropertiesDisplaySetting } from "../src/client/detail/DetailPropertiesDisplaySetting.tsx"
import {
  PROPERTIES_DISPLAY_STORAGE_KEY,
  readPropertiesDisplayMode,
  writePropertiesDisplayMode,
} from "../src/client/detail/property-display.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { DocumentDetailView } from "../src/client/views/DocumentDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

function doc(overrides: Partial<DocumentDto> & { id: string }): DocumentDto {
  const { id, ...rest } = overrides
  return {
    workspaceId: "default",
    kind: "doc",
    source: "matter",
    path: `/${id}`,
    title: id,
    labels: [],
    visibility: "workspace",
    rev: 1,
    contentRev: 1,
    createdAt: 1765000000000,
    updatedAt: 1766000000000,
    ...rest,
    id,
  }
}

const DOCS: readonly DocumentDto[] = [
  doc({ id: "DOC-1", title: "规范评审稿", labels: ["评审"], docTier: "plan", status: "proposed", createdBy: "dylan" }),
  doc({ id: "DOC-2", title: "客户端 UI 总规划", source: "repo", repoPath: "docs/plan.md", docTier: "architecture" }),
]

function option(mode: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`[data-properties-display-option="${mode}"]`)
  if (button === null) throw new Error(`missing display mode ${mode}`)
  return button
}

describe("DetailPropertiesDisplaySetting", () => {
  it("offers standard and compact with standard selected by default", async () => {
    await act(async () => { root.render(<DetailPropertiesDisplaySetting t={t} />) })
    expect(container.querySelectorAll("[data-properties-display-option]").length).toBe(2)
    expect(option("standard").getAttribute("aria-pressed")).toBe("true")
    expect(option("standard").getAttribute("data-selected")).toBe("true")
    expect(option("compact").getAttribute("aria-pressed")).toBe("false")
    expect(readPropertiesDisplayMode()).toBe("standard")
  })

  it("persists the selected mode and updates pressed state", async () => {
    await act(async () => { root.render(<DetailPropertiesDisplaySetting t={t} />) })
    await click(option("compact") ?? undefined)
    expect(window.localStorage.getItem(PROPERTIES_DISPLAY_STORAGE_KEY)).toBe("compact")
    expect(option("compact").getAttribute("aria-pressed")).toBe("true")
    expect(option("standard").getAttribute("aria-pressed")).toBe("false")
    expect(readPropertiesDisplayMode()).toBe("compact")

    await act(async () => { root.unmount() })
    root = createRoot(container)
    await act(async () => { root.render(<DetailPropertiesDisplaySetting t={t} />) })
    expect(option("compact").getAttribute("aria-pressed")).toBe("true")
    expect(option("standard").getAttribute("aria-pressed")).toBe("false")
  })

  it("normalizes unknown stored values back to standard", () => {
    window.localStorage.setItem(PROPERTIES_DISPLAY_STORAGE_KEY, "weird")
    expect(readPropertiesDisplayMode()).toBe("standard")
    writePropertiesDisplayMode("compact")
    expect(readPropertiesDisplayMode()).toBe("compact")
  })
})

describe("property display mode in document detail", () => {
  const source: MatterIssueSource = {
    ...createSampleIssueSource(),
    listDocuments: () => Promise.resolve(DOCS),
    getDocument: (documentId) => {
      const found = DOCS.find((entry) => entry.id === documentId)
      return found === undefined ? Promise.reject(new Error("missing")) : Promise.resolve(found)
    },
  }

  async function renderDocument(documentId = "DOC-1"): Promise<void> {
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId={documentId} />)
    })
    await flush()
  }

  function controllerRoot(): HTMLElement {
    const element = container.querySelector<HTMLElement>("[data-detail-view]")
    if (element === null) throw new Error("missing detail display controller")
    return element
  }

  function fields(): HTMLElement {
    const element = container.querySelector<HTMLElement>('[data-ui-template="fields"]')
    if (element === null) throw new Error("missing detail fields")
    return element
  }

  async function openDisplayPanel(): Promise<void> {
    const trigger = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "显示")
    await click(trigger)
    await flush()
  }

  it("defaults to standard and switches document properties to compact through the display panel", async () => {
    await renderDocument()
    const standardClass = fields().className
    expect(controllerRoot().getAttribute("data-properties-display")).toBe("standard")
    expect(fields().getAttribute("data-properties-display")).toBe("standard")
    expect(fields().className).not.toContain("fieldsCompact")

    await openDisplayPanel()
    expect(document.body.querySelector("[data-properties-display-setting]")).toBeTruthy()
    expect(option("standard").getAttribute("aria-pressed")).toBe("true")

    await click(option("compact"))
    expect(controllerRoot().getAttribute("data-properties-display")).toBe("compact")
    expect(fields().getAttribute("data-properties-display")).toBe("compact")
    expect(fields().className).not.toBe(standardClass)
    expect(fields().className).toContain("fieldsCompact")
    expect(window.localStorage.getItem(PROPERTIES_DISPLAY_STORAGE_KEY)).toBe("compact")

    // All document properties stay present in compact mode.
    for (const key of ["labels", "author", "tier", "status", "createdAt", "updatedAt", "relations"]) {
      expect(container.querySelector(`[data-prop="${key}"]`)).toBeTruthy()
    }

    await click(option("standard"))
    expect(controllerRoot().getAttribute("data-properties-display")).toBe("standard")
    expect(fields().getAttribute("data-properties-display")).toBe("standard")
    expect(fields().className).toBe(standardClass)
  })

  it("persists compact across reloads and applies to every document detail", async () => {
    writePropertiesDisplayMode("compact")
    await renderDocument("DOC-1")
    expect(controllerRoot().getAttribute("data-properties-display")).toBe("compact")
    expect(fields().getAttribute("data-properties-display")).toBe("compact")

    await act(async () => { root.unmount() })
    root = createRoot(container)
    await renderDocument("DOC-2")
    expect(controllerRoot().getAttribute("data-properties-display")).toBe("compact")
    expect(fields().getAttribute("data-properties-display")).toBe("compact")
  })
})
