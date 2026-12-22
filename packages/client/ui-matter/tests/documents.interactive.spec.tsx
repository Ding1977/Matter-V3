// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { DocumentsSection } from "../src/client/views/DocumentsSection.tsx"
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
  document.body.appendChild(container)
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
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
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
    visibility: "inherit",
    rev: 1,
    contentRev: 1,
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...rest,
    id,
  }
}

const DOCS: readonly DocumentDto[] = [
  doc({ id: "DOC-1", title: "规范评审稿", labels: ["评审", "规范"], docTier: "plan" }),
  doc({ id: "DOC-2", title: "客户端 UI 总规划", source: "repo", repoPath: "docs/plan.md", docTier: "architecture", lifecycle: "proposed" }),
  doc({ id: "DOC-3", title: "子文档", parentId: "DOC-1", path: "/DOC-1/DOC-3" }),
]

describe("DocumentsSection", () => {
  it("renders only the default all view, shows system and user tags, and opens rows", async () => {
    const onOpenDocument = vi.fn()
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={onOpenDocument} />)
    })
    await flush()

    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.textContent).toContain("全部")
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-doc-row]"))
    expect(rows.map((row) => row.getAttribute("data-doc-row"))).toEqual(["DOC-1", "DOC-3", "DOC-2"])
    const rowText = (id: string): string => container.querySelector(`[data-doc-row="${id}"]`)?.textContent ?? ""
    expect(rowText("DOC-1")).toContain("规范评审稿")
    expect(rowText("DOC-1")).toContain("评审")
    expect(rowText("DOC-1")).toContain("规范")
    expect(rowText("DOC-2")).toContain("仓库")
    expect(rowText("DOC-2")).toContain("架构地图")
    expect(rowText("DOC-2")).toContain("提案中")

    await click(container.querySelector('[data-doc-row="DOC-1"] button'))
    expect(onOpenDocument).toHaveBeenCalledWith(expect.objectContaining({ id: "DOC-1" }))
  })

  it("shows direct subdocument links only when the display option is enabled", async () => {
    const onOpenDocument = vi.fn()
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={onOpenDocument} />)
    })
    await flush()
    expect(container.querySelector("[data-doc-children]")).toBeNull()

    // Open display settings, toggle "显示子文档", and check the nested link row.
    await click(container.querySelector('[aria-label="显示"]'))
    await flush()
    const toggle = Array.from(document.querySelectorAll<HTMLElement>('[role="switch"]'))
      .find((node) => node.getAttribute("aria-label") === "显示子文档")
    expect(toggle).toBeTruthy()
    await click(toggle)
    await act(async () => {
      // The popover stays open over the list; close it by toggling the trigger again.
      const trigger = container.ownerDocument.querySelector<HTMLElement>('[aria-label="显示"]')
      if (trigger !== null) trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await flush()
    const children = container.querySelector("[data-doc-children]")
    expect(children?.textContent ?? "").toContain("嵌套文档 1 篇")
    expect(children?.textContent ?? "").toContain("子文档")
    // Pressing Enter on the nested child button must not bubble to the row link.
    const childButton = children?.querySelector("button")
    await act(async () => {
      childButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    })
    expect(onOpenDocument).not.toHaveBeenCalled()
  })

  it("edits labels from the row context menu and saves under the document revision", async () => {
    const updateDocument = vi.fn((request: { documentId: string; baseRev: number; patch: { labels?: readonly string[] } }) =>
      Promise.resolve({ ...DOCS[0]!, labels: request.patch.labels ?? [], rev: DOCS[0]!.rev + 1 }))
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
      updateDocument,
    }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    const row = container.querySelector<HTMLElement>('[data-doc-row="DOC-1"]')
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const editItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.includes("编辑标签"))
    expect(editItem).toBeTruthy()
    await click(editItem)
    await flush()
    const dialog = document.querySelector('[role="dialog"][aria-label="编辑标签"]')
    expect(dialog).toBeTruthy()
    const save = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "保存标签")
    await click(save)
    await flush()
    expect(updateDocument).toHaveBeenCalledWith({
      documentId: "DOC-1",
      baseRev: 1,
      patch: { labels: ["评审", "规范"] },
    })
  })

  it("persists custom views after renaming and allows deleting only user views", async () => {
    window.localStorage.setItem("matter.ui-matter.doc-views.v1", JSON.stringify({
      views: [
        { id: "all", name: "全部", builtin: true, type: "list", groupBy: "none", sort: "manual", sortDir: "asc", compact: false, showEmptyGroups: false, showSubdocs: false, properties: { labels: true, tier: true, source: true, lifecycle: true, project: true, updated: true }, filter: { logic: "and", conditions: [] }, query: "" },
        { id: "v1", name: "规范", type: "list", groupBy: "tier", sort: "title", sortDir: "asc", compact: true, showEmptyGroups: false, showSubdocs: false, properties: { labels: true, tier: true, source: true, lifecycle: true, project: true, updated: true }, filter: { logic: "and", conditions: [{ field: "source", op: "is", value: "repo" }] }, query: "" },
      ],
      activeId: "v1",
    }))
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent?.split(" ")[0])).toEqual(["全部", "规范"])
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-doc-row]"))
    expect(rows.map((row) => row.getAttribute("data-doc-row"))).toEqual(["DOC-2"])
    // Grouped by tier renders a group header label.
    expect(container.textContent).toContain("架构地图")
  })
})

describe("DocumentDetailView", () => {
  it("renders system tags, user labels, subdocuments and a read-only repository body", async () => {
    const repoDoc = DOCS[1]!
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
      getDocument: () => Promise.resolve(repoDoc),
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-2" />)
    })
    await flush()

    expect(container.querySelector('[data-matter-detail="document"]')).toBeTruthy()
    const props = container.querySelector('[data-prop="labels"]')?.textContent ?? ""
    expect(props).toContain("未打标签")
    const sourceRow = container.querySelector('[data-prop="source"]')?.textContent ?? ""
    expect(sourceRow).toContain("仓库")
    expect(sourceRow).toContain("docs/plan.md")
    const tierRow = container.querySelector('[data-prop="tier"]')?.textContent ?? ""
    expect(tierRow).toContain("架构地图")
    const lifecycleRow = container.querySelector('[data-prop="lifecycle"]')?.textContent ?? ""
    expect(lifecycleRow).toContain("提案中")
    expect(container.querySelector("[data-doc-subdocs-block]")?.textContent ?? "").toContain("还没有子文档")
    expect(container.querySelector('[data-doc-body-source="repo"]')?.textContent).toContain("只读")
  })

  it("lists direct child documents and opens them", async () => {
    const matterDoc = DOCS[0]!
    const onOpenDocument = vi.fn()
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
      getDocument: () => Promise.resolve(matterDoc),
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-1" onOpenDocument={onOpenDocument} />)
    })
    await flush()
    const child = container.querySelector('[data-doc-subdoc="DOC-3"]')
    expect(child?.textContent ?? "").toContain("子文档")
    await click(child)
    expect(onOpenDocument).toHaveBeenCalledWith(expect.objectContaining({ id: "DOC-3" }))
  })
})
