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
  it("shows the issues list without the detail rail until an issue is selected", async () => {
    await render("issues")
    expect(container.querySelector('[data-matter-page="issues"]')).toBeTruthy()
    expect(container.textContent).toContain("ISS-18")
    const rail = container.querySelector<HTMLElement>("[data-matter-right-rail]")
    expect(rail?.hidden).toBe(true)
    expect(container.querySelector('button[aria-label="打开详情栏"]')).toBeNull()
  })

  it("opens the selected issue in the optional right rail and keeps the workspace mounted", async () => {
    await render("issues")
    const workspaceRoot = container.querySelector('[data-matter-view="workspace"]')
    await click(buttonWith("ISS-18"))
    await flush()
    expect(container.querySelector<HTMLElement>('[data-matter-right-rail]')?.hidden).toBe(false)
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-column]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-embedded="true"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-view="workspace"]')).toBe(workspaceRoot)
    expect(container.textContent).not.toContain("返回列表")
    // The detail column does not draw the old width handles inside the rail.
    expect(container.querySelector('[role="separator"]')).toBeNull()

    await click(buttonWith("收起详情栏"))
    await flush()
    expect(container.querySelector<HTMLElement>('[data-matter-right-rail]')?.hidden).toBe(true)
    expect(container.querySelector('[data-matter-view="workspace"]')).toBe(workspaceRoot)
    // Reopening from the header toggle restores the selected issue.
    await click(buttonWith("打开详情栏"))
    await flush()
    expect(container.querySelector<HTMLElement>('[data-matter-right-rail]')?.hidden).toBe(false)
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeTruthy()
  })

  it("opens a selected project in the detail rail and renders docs without a third column", async () => {
    await render("projects")
    expect(container.querySelector('[data-matter-page="projects"]')).toBeTruthy()
    expect(container.querySelector<HTMLElement>("[data-matter-right-rail]")?.hidden).toBe(true)
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true")
    expect(tabs[0]?.textContent).toBe("全部项目")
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
