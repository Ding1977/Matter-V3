// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { DOC_VIEW_STORAGE_KEY } from "../src/client/doc-views.ts"
import { createTranslator } from "../src/client/locale.ts"
import { PROJECT_VIEW_STORAGE_KEY } from "../src/client/project-views.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { VIEW_STORAGE_KEY } from "../src/client/views.ts"
import { DocumentsSection } from "../src/client/views/DocumentsSection.tsx"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { WorkspaceView } from "../src/client/views/WorkspaceView.tsx"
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
  document.body.querySelectorAll('[role="dialog"], [data-menu-material], [data-menu-backing]').forEach((node) => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

/** Legacy click-only dispatch kept for opening triggers. */
async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
  await flush()
}

/**
 * Full pointer sequence as a browser sends it for one click. The pointerdown
 * flush lets React commit any capture-phase outside-click state change before
 * the later events fire, so an unmounted target fails the following click.
 */
async function pointerClick(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
}

async function pressEscape(target: EventTarget): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  })
  await flush()
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

function menuitem(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find((button) => button.textContent?.trim() === text)
}

function displayButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('button[aria-label="显示"]')
}

function filterButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"][aria-label^="筛选"]')
}

function panelButton(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    .find((button) => button.textContent?.trim() === text)
}

/** Open a SelectMenu inside the open popover and choose an option with the real pointer sequence. */
async function chooseMenuWithPointer(trigger: Element | null | undefined, option: string): Promise<void> {
  expect(trigger, "select trigger").toBeTruthy()
  await click(trigger)
  const item = menuitem(option)
  expect(item, `menu option ${option}`).toBeTruthy()
  await pointerClick(item)
}

const DOCS: readonly DocumentDto[] = [
  {
    workspaceId: "default",
    kind: "doc",
    source: "matter",
    path: "/DOC-1",
    id: "DOC-1",
    title: "规范评审稿",
    status: "implemented",
    labels: ["评审"],
    visibility: "workspace",
    createdBy: "USR-1",
    authorName: "林默",
    rev: 1,
    contentRev: 1,
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
  },
  {
    workspaceId: "default",
    kind: "doc",
    source: "matter",
    path: "/DOC-2",
    id: "DOC-2",
    title: "客户端 UI 总规划",
    status: "proposed",
    labels: ["规范"],
    visibility: "workspace",
    createdBy: "USR-1",
    authorName: "林默",
    rev: 1,
    contentRev: 1,
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
  },
]

async function renderIssues(): Promise<void> {
  await act(async () => {
    root.render(
      <WorkspaceView
        source={createSampleIssueSource()}
        sourceKind="remote"
        t={t}
        onOpenIssue={() => undefined}
        titleKey="tab_issues"
        introKey="introIssues"
      />,
    )
  })
  await flush()
}

describe("Popover with portaled SelectMenu", () => {
  it("keeps the issue display popover open and saves grouping after a real pointer choice", async () => {
    await renderIssues()
    await click(displayButton())
    expect(dialog()).toBeTruthy()

    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="分组"]')
    expect(trigger?.textContent?.trim()).toBe("状态")
    await chooseMenuWithPointer(trigger, "优先级")

    expect(dialog(), "display popover stays mounted").toBeTruthy()
    expect(document.querySelectorAll('button[role="menuitem"]')).toHaveLength(0)
    expect(dialog()?.querySelector('button[aria-label="分组"]')?.textContent?.trim()).toBe("优先级")
    const stored = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ groupBy?: string }>
    }
    expect(stored.views?.[0]?.groupBy).toBe("priority")
  })

  it("keeps the timeline display options popover open and saves zoom after a real pointer choice", async () => {
    await renderIssues()
    await click(displayButton())
    await click(panelButton("时间轴"))
    expect(dialog()?.querySelector("[data-timeline-options]")).toBeTruthy()

    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="时间轴缩放"]')
    await chooseMenuWithPointer(trigger, "季")

    expect(dialog(), "timeline display popover stays mounted").toBeTruthy()
    expect(dialog()?.querySelector('button[aria-label="时间轴缩放"]')?.textContent).toContain("季")
    const stored = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ type?: string; timeline?: { zoom?: number } }>
    }
    expect(stored.views?.[0]?.type).toBe("timeline")
    expect(Number(stored.views?.[0]?.timeline?.zoom)).toBeCloseTo(0.9, 5)
  })

  it("keeps the project display popover open and saves grouping after a real pointer choice", async () => {
    await act(async () => {
      root.render(<MatterCentralPage domain="projects" source={createSampleIssueSource()} sourceKind="sample" t={t} />)
    })
    await flush()
    await click(displayButton())
    expect(dialog()?.querySelector("[data-project-display]")).toBeTruthy()

    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="分组"]')
    await chooseMenuWithPointer(trigger, "优先级")

    expect(dialog(), "project display popover stays mounted").toBeTruthy()
    expect(dialog()?.querySelector('button[aria-label="分组"]')?.textContent?.trim()).toBe("优先级")
    const stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ groupBy?: string }>
    }
    expect(stored.views?.[0]?.groupBy).toBe("priority")
  })

  it("keeps the document display popover open and saves grouping after a real pointer choice", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
    }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    await click(displayButton())
    expect(dialog()?.querySelector("[data-document-display-panel]")).toBeTruthy()

    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="分组"]')
    await chooseMenuWithPointer(trigger, "标签")

    expect(dialog(), "document display popover stays mounted").toBeTruthy()
    expect(dialog()?.querySelector('button[aria-label="分组"]')?.textContent?.trim()).toBe("标签")
    const stored = JSON.parse(window.localStorage.getItem(DOC_VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ groupBy?: string }>
    }
    expect(stored.views?.[0]?.groupBy).toBe("tags")
  })

  it("chooses a filter field from the filter popover with the real pointer sequence", async () => {
    await renderIssues()
    await click(filterButton())
    expect(dialog()).toBeTruthy()
    await click(panelButton("添加条件"))
    expect(dialog()?.querySelector('button[aria-label="筛选字段"]')?.textContent?.trim()).toBe("状态")

    await chooseMenuWithPointer(dialog()?.querySelector('button[aria-label="筛选字段"]'), "优先级")

    expect(dialog(), "filter popover stays mounted").toBeTruthy()
    expect(dialog()?.querySelector('button[aria-label="筛选字段"]')?.textContent?.trim()).toBe("优先级")
  })

  it("chooses the project filter logic from the project filter popover", async () => {
    await act(async () => {
      root.render(<MatterCentralPage domain="projects" source={createSampleIssueSource()} sourceKind="sample" t={t} />)
    })
    await flush()
    await click(filterButton())
    expect(dialog()?.querySelector("[data-project-filters]")).toBeTruthy()
    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="条件关系"]')
    expect(trigger?.textContent?.trim()).toBe("满足全部条件")

    await chooseMenuWithPointer(trigger, "满足任一条件")

    expect(dialog(), "project filter popover stays mounted").toBeTruthy()
    expect(dialog()?.querySelector('button[aria-label="条件关系"]')?.textContent?.trim()).toBe("满足任一条件")
  })

  it("closes only the dropdown on the first Escape and the popover on the second", async () => {
    await renderIssues()
    await click(displayButton())
    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="分组"]')
    await click(trigger)
    const item = menuitem("优先级")
    expect(item).toBeTruthy()

    await pressEscape(item ?? document.body)

    expect(document.querySelectorAll('button[role="menuitem"]')).toHaveLength(0)
    expect(dialog(), "popover survives the first Escape").toBeTruthy()

    await pressEscape(document.activeElement ?? document.body)

    expect(dialog(), "second Escape closes the popover").toBeNull()
    expect(document.activeElement).toBe(displayButton())
  })

  it("still closes the popover on pointerdown outside both panel and menu, and keeps it on panel clicks", async () => {
    await renderIssues()
    await click(displayButton())
    const trigger = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="分组"]')
    await click(trigger)
    const item = menuitem("优先级")
    expect(item).toBeTruthy()

    // A pointer press on the panel itself closes the dropdown but not the popover.
    await act(async () => {
      dialog()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    })
    await flush()
    expect(document.querySelectorAll('button[role="menuitem"]')).toHaveLength(0)
    expect(dialog(), "panel pulse keeps the popover").toBeTruthy()

    // A pointer press on the page outside everything closes the popover.
    await act(async () => {
      container.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    })
    await flush()
    expect(dialog(), "outside pointerdown closes the popover").toBeNull()
  })
})
