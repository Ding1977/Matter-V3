// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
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
    expect(container.textContent).toContain("返回列表")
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

  it("opens a selected project in the detail rail and renders docs without a third column", async () => {
    await render("projects")
    expect(container.querySelector('[data-matter-page="projects"]')).toBeTruthy()
    expect(container.querySelector<HTMLElement>("[data-matter-right-rail]")?.hidden).toBe(true)
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true")
    expect(tabs[0]?.textContent).toBe("全部项目 2")
    expect(container.textContent).toContain("Matter 客户端 v2")

    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    expect(container.querySelector<HTMLElement>("[data-matter-right-rail]")?.hidden).toBe(false)
    expect(container.querySelector('[data-matter-project-detail="PRJ-1"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-project-detail]')?.textContent).toContain("项目概览")
    await click(buttonWith("收起详情栏"))
    await flush()
    expect(container.querySelector<HTMLElement>("[data-matter-right-rail]")?.hidden).toBe(true)

    await render("docs")
    expect(container.querySelector('[data-matter-page="docs"]')).toBeTruthy()
    expect(container.querySelector("[data-matter-right-rail]")).toBeNull()
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(container.textContent).toContain("产品设计")
  })
})
