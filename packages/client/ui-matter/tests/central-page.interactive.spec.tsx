// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { MatterCentralPage, type MatterDomain } from "../src/client/views/MatterCentralPage.tsx"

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
  document.body.querySelectorAll("[data-matter-document-delete-dialog], [data-matter-delete-dialog]")
    .forEach((node) => { node.remove() })
  window.history.replaceState(null, "", "/")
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

function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button"))
    .find((button) => button.textContent?.includes(text) || button.getAttribute("aria-label") === text)
}

async function render(domain: MatterDomain): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain={domain} source={createSampleIssueSource()} sourceKind="sample" t={t} />)
  })
  await flush()
}

describe("MatterCentralPage", () => {
  it("shows the issues list without any right rail", async () => {
    await render("issues")
    expect(container.querySelector('[data-matter-page="issues"]')).toBeTruthy()
    expect(container.textContent).toContain("ISS-18")
    expect(container.querySelector("[data-matter-right-rail]")).toBeNull()
    expect(container.querySelector("[data-matter-detail-view]")).toBeNull()
  })

  it("opens the selected issue as a full page in the main panel and returns to the same list", async () => {
    await render("issues")
    const workspaceRoot = container.querySelector('[data-matter-view="workspace"]')
    await click(buttonWith("ISS-18"))
    await flush()
    expect(container.querySelector("[data-matter-right-rail]")).toBeNull()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-column]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-embedded="true"]')).toBeNull()
    const topbar = container.querySelector<HTMLElement>("[data-matter-detail-topbar]")
    expect(topbar).toBeTruthy()
    expect(topbar?.textContent).toContain("ISS-18")
    expect(topbar?.textContent).toContain("工单看板按状态分栏")
    expect(buttonWith("返回列表")?.textContent?.trim()).toBe("工单")
    // The list stays mounted but hidden while the detail page is open.
    expect(container.querySelector('[data-matter-view="workspace"]')).toBe(workspaceRoot)
    expect(container.querySelector('[data-matter-workspace-pane]')?.className).toContain("pagePaneHidden")
    expect(container.querySelector('[data-matter-list="issues"]')).toBeTruthy()

    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector("[data-matter-detail-view]")).toBeNull()
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeNull()
    expect(container.querySelector('[data-matter-workspace-pane]')?.className).not.toContain("pagePaneHidden")
    expect(container.querySelector('[data-matter-view="workspace"]')).toBe(workspaceRoot)
    expect(container.querySelector('[data-matter-list="issues"]')).toBeTruthy()
  })

  it("offers breadcrumb actions, favorite persistence, copy link and refresh on the detail top bar", async () => {
    const sample = createSampleIssueSource()
    let gets = 0
    const source = {
      ...sample,
      get: (issueId: string) => {
        gets += 1
        return sample.get(issueId)
      },
    }
    const writeText = vi.fn((_value: string) => Promise.resolve())
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    await act(async () => {
      root.render(<MatterCentralPage domain="issues" source={source} sourceKind="sample" t={t} />)
    })
    await flush()
    await click(buttonWith("ISS-18"))
    await flush()
    const topbar = container.querySelector<HTMLElement>("[data-matter-detail-topbar]")
    expect(topbar?.getAttribute("data-window-drag")).toBe("true")
    const favorite = topbar?.querySelector<HTMLButtonElement>('button[aria-label="收藏工单"]')
    expect(favorite?.getAttribute("aria-pressed")).toBe("false")
    await click(favorite)
    expect(favorite?.getAttribute("aria-pressed")).toBe("true")
    expect(favorite?.getAttribute("aria-label")).toBe("取消收藏")
    expect(window.localStorage.getItem("matter.ui-matter.favorites.v1")).toContain("ISS-18")
    await click(favorite)
    expect(favorite?.getAttribute("aria-pressed")).toBe("false")

    await click(topbar?.querySelector('button[aria-label="复制工单链接"]'))
    await flush()
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = String(writeText.mock.calls[0]?.[0] ?? "")
    expect(copied).toContain("issue=ISS-18")
    expect(copied).not.toContain("token=")
    expect(topbar?.querySelector('[role="status"]')?.textContent).toBe(t("detailCopiedLink"))

    const getsBefore = gets
    await click(topbar?.querySelector('button[aria-label="刷新工单"]'))
    await flush()
    expect(gets).toBeGreaterThan(getsBefore)

    await click(topbar?.querySelector('button[aria-label="更多操作"]'))
    await flush()
    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .map((button) => button.textContent?.trim())
    expect(items).toEqual([
      t("detailCopyLink"),
      t("detailCopyId"),
      t("detailCopyTitle"),
      t("detailFavorite"),
      t("detailRefresh"),
      t("contextDeleteIssue"),
      t("backToList"),
    ])
    const back = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === t("backToList"))
    await click(back)
    await flush()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeNull()
  })

  it("navigates from a board card to the full-page issue detail", async () => {
    await render("issues")
    await click(buttonWith("显示"))
    const board = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find((button) => button.textContent?.trim() === "看板")
    await click(board)
    await click(buttonWith("显示"))
    const card = container.querySelector<HTMLButtonElement>('button[data-issue-id="ISS-11"]')
    expect(card).toBeTruthy()
    await click(card)
    await flush()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail="ISS-11"]')).toBeTruthy()
  })

  it("opens a selected project as a full-page detail without any right rail", async () => {
    await render("projects")
    expect(container.querySelector('[data-matter-page="projects"]')).toBeTruthy()
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true")
    expect(tabs[0]?.textContent).toBe("全部项目 2")
    expect(container.textContent).toContain("Matter 客户端 v2")

    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    expect(container.querySelector('[data-matter-right-rail]')).toBeNull()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-project-detail="PRJ-1"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-project-detail] [data-project-overview-editor]')).toBeTruthy()
    expect(container.querySelector('[data-matter-project-detail]')?.textContent).toContain("健康度")
    // The shared top bar returns to the hidden project list.
    const back = container.querySelector<HTMLButtonElement>('[data-matter-detail-topbar] nav button')
    await click(back)
    await flush()
    expect(container.querySelector('[data-matter-project-detail="PRJ-1"]')).toBeNull()
    expect(container.querySelector('[data-matter-list="projects"]')).toBeTruthy()

    await render("docs")
    expect(container.querySelector('[data-matter-page="docs"]')).toBeTruthy()
    expect(container.querySelector("[data-matter-right-rail]")).toBeNull()
    expect(container.querySelector('[data-matter-view="workspace"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-section="docs"]')).toBeTruthy()
    expect(container.textContent).toContain("浏览工作区与仓库文档")
    const docTabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(docTabs).toHaveLength(1)
    expect(docTabs[0]?.textContent).toContain("全部")
    expect(container.textContent).toContain("Matter 右栏交互规格")
    await click(container.querySelector('[data-doc-row="DOC-3"] button'))
    await flush()
    expect(container.querySelector('[data-matter-detail-kind="document"]')?.textContent).toContain("Matter 右栏交互规格")
    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector('[data-matter-section="docs"]')).toBeTruthy()
  })

  it("supports ?doc= deep links, clears the query on back, highlights the row and deletes back to the list", async () => {
    window.history.replaceState(null, "", "/?doc=DOC-3")
    await render("docs")
    expect(container.querySelector('[data-matter-detail="DOC-3"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-kind="document"]')?.textContent).toContain("Matter 右栏交互规格")
    expect(container.querySelector('[data-matter-workspace-pane]')?.className).toContain("pagePaneHidden")
    expect(container.querySelector('[data-doc-row="DOC-3"]')?.getAttribute("data-selected")).toBe("true")

    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector('[data-matter-detail="DOC-3"]')).toBeNull()
    expect(window.location.search).not.toContain("doc=")
    expect(container.querySelector('[data-doc-row="DOC-3"]')?.getAttribute("data-selected")).toBe("false")

    await click(container.querySelector('[data-doc-row="DOC-3"] button'))
    await flush()
    expect(window.location.search).toContain("doc=DOC-3")
    const topbar = container.querySelector<HTMLElement>("[data-matter-detail-topbar]")
    await click(topbar?.querySelector('button[aria-label="更多操作"]'))
    await flush()
    const del = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === t("docDeleteAction"))
    await click(del)
    await flush()
    const dialog = document.body.querySelector<HTMLElement>("[data-matter-document-delete-dialog]")
    expect(dialog?.textContent).toContain("DOC-3")
    const confirm = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find((button) => button.textContent?.trim() === t("docDeleteAction"))
    await click(confirm)
    await flush()
    expect(container.querySelector("[data-matter-detail-view]")).toBeNull()
    expect(container.querySelector('[data-doc-row="DOC-3"]')).toBeNull()
    expect(window.location.search).not.toContain("doc=")
  })

  it("reports a failed ?doc= deep-link load on the list instead of swallowing it", async () => {
    window.history.replaceState(null, "", "/?doc=DOC-3")
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...sample,
      getDocument: () => Promise.reject(new Error("deep link offline")),
    }
    await act(async () => {
      root.render(<MatterCentralPage domain="docs" source={source} sourceKind="sample" t={t} />)
    })
    await flush()

    const notice = container.querySelector('[data-doc-deeplink-error]')
    expect(notice?.getAttribute("role")).toBe("alert")
    expect(notice?.textContent).toContain(t("loadFailed"))
    expect(notice?.textContent).toContain("deep link offline")
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeNull()
    expect(container.querySelector('[data-matter-workspace-pane]')?.className).not.toContain("pagePaneHidden")
    expect(container.querySelector('[data-doc-row="DOC-3"]')).toBeTruthy()
  })

  it("reports a missing ?doc= deep link as an explicit error state", async () => {
    window.history.replaceState(null, "", "/?doc=DOC-404")
    await render("docs")

    const notice = container.querySelector('[data-doc-deeplink-error]')
    expect(notice?.getAttribute("role")).toBe("alert")
    expect(notice?.textContent).toContain(t("loadFailed"))
    expect(notice?.textContent).toContain("DOC-404")
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeNull()
    expect(container.querySelector("[data-matter-workspace-pane]")).toBeTruthy()
    expect(container.querySelector('[data-doc-row="DOC-3"]')).toBeTruthy()
  })

  it("keeps the delete dialog open with the error on failure, ignores duplicate submits and returns to the list on success", async () => {
    window.history.replaceState(null, "", "/?doc=DOC-3")
    let attempts = 0
    const sample = createSampleIssueSource()
    const deleteDocument = vi.fn((request: Parameters<NonNullable<MatterIssueSource["deleteDocument"]>>[0]) => {
      attempts += 1
      if (attempts === 1) return Promise.reject(new Error("delete offline"))
      return sample.deleteDocument!(request)
    })
    const source: MatterIssueSource = { ...sample, deleteDocument }
    await act(async () => {
      root.render(<MatterCentralPage domain="docs" source={source} sourceKind="sample" t={t} />)
    })
    await flush()

    const topbar = container.querySelector<HTMLElement>("[data-matter-detail-topbar]")
    await click(topbar?.querySelector('button[aria-label="更多操作"]'))
    await flush()
    const del = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === t("docDeleteAction"))
    await click(del)
    await flush()
    const confirmButton = (): HTMLButtonElement | undefined =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>("[data-matter-document-delete-dialog] button"))
        .find((button) => button.textContent?.trim() === t("docDeleteAction"))

    // Two clicks in the same tick must only submit once while the first request is in flight.
    await act(async () => {
      const confirm = confirmButton()
      expect(confirm).toBeTruthy()
      confirm?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      confirm?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await flush()
    expect(deleteDocument).toHaveBeenCalledTimes(1)
    const alert = document.body.querySelector('[data-matter-document-delete-dialog] [role="alert"]')
    expect(alert?.textContent).toContain(t("deleteIssueFailed"))
    expect(alert?.textContent).toContain("delete offline")
    expect(document.body.querySelector("[data-matter-document-delete-dialog]")).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail="DOC-3"]')).toBeTruthy()
    expect(window.location.search).toContain("doc=DOC-3")

    await act(async () => {
      const confirm = confirmButton()
      expect(confirm).toBeTruthy()
      confirm?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      confirm?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await flush()
    await flush()
    expect(deleteDocument).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector("[data-matter-document-delete-dialog]")).toBeNull()
    expect(container.querySelector("[data-matter-detail-view]")).toBeNull()
    expect(container.querySelector('[data-doc-row="DOC-3"]')).toBeNull()
    expect(window.location.search).not.toContain("doc=")
  })
})
