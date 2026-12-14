// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { MatterPage } from "../src/client/views/MatterPage.tsx"
import { WorkspaceView } from "../src/client/views/WorkspaceView.tsx"

const t = createTranslator()

/** One minimal work item for the interaction tests. */
function issue(id: string, title: string, status: string, priority: string): IssueDto {
  return {
    id,
    workspaceId: "default",
    title,
    status,
    issueType: "task",
    priority,
    areas: [],
    labels: [],
    rev: 1,
    contentRev: 1,
    createdAt: 1,
    updatedAt: 1,
  }
}

/** A minimal detail payload. */
function detailOf(entry: IssueDto): IssueDetailDto {
  return { issue: entry, assignees: [], links: [] }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

/** Let the source promise settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** Click one element inside act. */
async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

/** Set a native control value through React's input listener. */
async function setControlValue(
  element: HTMLInputElement | HTMLSelectElement | null | undefined,
  value: string,
): Promise<void> {
  if (element === null || element === undefined) throw new Error("control is missing")
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
  })
}

/** Find a button whose text contains the given string. */
function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

/** Find a tab whose text is exactly the given label. */
function tabWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find((button) => button.textContent?.trim() === text)
}

describe("WorkspaceView", () => {
  it("renders the work items after the list resolves and opens a detail from a row", async () => {
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="sample" t={t} onOpenIssue={onOpenIssue} />)
    })
    await flush()

    expect(container.textContent).toContain("ISS-18")
    expect(container.textContent).toContain("工单看板按状态分栏")
    expect(container.textContent).toContain("示例数据")

    await click(buttonWith("ISS-18"))
    expect(onOpenIssue).toHaveBeenCalledTimes(1)
    expect(onOpenIssue.mock.calls[0]?.[0]).toMatchObject({ id: "ISS-18" })
  })

  it("switches to the board and opens a detail from a card", async () => {
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={onOpenIssue} />)
    })
    await flush()
    expect(container.textContent).not.toContain("示例数据")

    await click(tabWith("看板"))
    const card = container.querySelector<HTMLButtonElement>('button[data-issue-id="ISS-18"]')
    expect(card).toBeTruthy()
    await click(card)
    expect(onOpenIssue).toHaveBeenCalledWith(expect.objectContaining({ id: "ISS-18" }))
  })

  it("shows empty states for the other sections and keeps the list when coming back", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()

    await click(tabWith("项目"))
    expect(container.textContent).toContain("项目页面将在后续阶段接入")
    expect(container.textContent).not.toContain("ISS-18")

    await click(tabWith("成员"))
    expect(container.textContent).toContain("成员页面将在后续阶段接入")

    await click(tabWith("工单"))
    expect(container.textContent).toContain("ISS-18")
  })

  it("shows a failure with retry and recovers on a second read", async () => {
    let attempts = 0
    const source: MatterIssueSource = {
      list: () => {
        attempts += 1
        return attempts === 1
          ? Promise.reject(new Error("offline"))
          : Promise.resolve([issue("ISS-1", "恢复后的工单", "todo", "p2")])
      },
      get: () => Promise.reject(new Error("unused")),
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    expect(container.textContent).toContain("加载失败")

    await click(buttonWith("重试"))
    await flush()
    expect(container.textContent).toContain("恢复后的工单")
    expect(attempts).toBe(2)
  })

  it("shows the empty message for a list with no work items", async () => {
    const source: MatterIssueSource = {
      list: () => Promise.resolve([]),
      get: () => Promise.reject(new Error("unused")),
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    expect(container.textContent).toContain("还没有工单")
  })

  it("filters list and board by the same state and counts only visible matches", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()

    const status = container.querySelector<HTMLSelectElement>('select[aria-label="状态"]')
    await setControlValue(status, "in_progress")
    expect(container.textContent).toContain("2 条工单")
    expect(container.textContent).toContain("ISS-18")
    expect(container.textContent).not.toContain("ISS-11")

    await click(tabWith("看板"))
    expect(container.querySelectorAll("button[data-issue-id]")).toHaveLength(2)
    expect(container.querySelector('button[data-issue-id="ISS-18"]')).toBeTruthy()
    expect(container.querySelector('button[data-issue-id="ISS-11"]')).toBeNull()

    await click(buttonWith("清除筛选"))
    await flush()
    expect(container.textContent).toContain("9 条工单")
  })

  it("searches by id or title and offers a reset when nothing matches", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')
    await setControlValue(search, "看板")
    expect(container.querySelectorAll('[data-matter-list="issues"] li')).toHaveLength(1)
    expect(container.textContent).toContain("ISS-18")

    await setControlValue(search, "no-such-issue")
    expect(container.textContent).toContain("没有符合条件的工单")
    await click(buttonWith("清除筛选"))
    await flush()
    expect(container.textContent).toContain("ISS-21")
  })

  it("filters by project and exposes project labels from the source", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="项目"]')
    expect(Array.from(select?.options ?? []).map((option) => option.textContent)).toContain("Matter V3")
    await setControlValue(select, "PRJ-1")
    expect(container.textContent).toContain("9 条工单")
  })
})

describe("IssueDetailView", () => {
  it("renders fields, description blocks and linked documents", async () => {
    await act(async () => {
      root.render(<IssueDetailView source={createSampleIssueSource()} t={t} issueId="ISS-18" />)
    })
    await flush()

    expect(container.textContent).toContain("工单看板按状态分栏")
    expect(container.textContent).toContain("ISS-18")
    expect(container.textContent).toContain("进行中")
    expect(container.textContent).toContain("目标")
    expect(container.textContent).toContain("Matter V3")
    expect(container.textContent).toContain("工单看板与列表")
    expect(container.textContent).toContain("DOC-3")
    expect(container.textContent).toContain("交付物")
    expect(container.textContent).toContain("我, 小帮手")
    expect(container.querySelectorAll("ul li").length).toBeGreaterThan(0)
  })

  it("shows a failure with retry when the detail read rejects", async () => {
    const source: MatterIssueSource = {
      list: () => Promise.resolve([]),
      get: () => Promise.reject(new Error("issue/not-found")),
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId="ISS-404" />)
    })
    await flush()
    expect(container.textContent).toContain("加载失败")
    expect(buttonWith("重试")).toBeTruthy()
  })

  it("reloads when the issue id changes", async () => {
    const source: MatterIssueSource = {
      list: () => Promise.resolve([]),
      get: (issueId) => Promise.resolve(detailOf(issue(issueId, `标题 ${issueId}`, "todo", "p2"))),
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />)
    })
    await flush()
    expect(container.textContent).toContain("标题 ISS-1")

    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId="ISS-2" />)
    })
    await flush()
    expect(container.textContent).toContain("标题 ISS-2")
  })
})

describe("MatterPage", () => {
  it("opens a detail inside the single page and returns to the workspace", async () => {
    await act(async () => {
      root.render(<MatterPage source={createSampleIssueSource()} sourceKind="sample" t={t} />)
    })
    await flush()
    expect(container.querySelector('[data-matter-page="matter"]')).toBeTruthy()
    expect(container.textContent).toContain("ISS-18")

    await click(buttonWith("ISS-18"))
    await flush()
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeTruthy()
    expect(container.textContent).toContain("返回列表")
    const pane = container.querySelector('[data-matter-workspace-pane]')
    expect(pane?.className).toContain("pagePaneHidden")
    // the workspace stays mounted, so its section/view choice survives.
    expect(container.querySelector('[data-matter-list="issues"]')).toBeTruthy()

    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector('[data-matter-detail="ISS-18"]')).toBeNull()
    expect(container.querySelector('[data-matter-workspace-pane]')?.className).not.toContain("pagePaneHidden")
  })

  it("keeps the board view when returning from a card", async () => {
    await act(async () => {
      root.render(<MatterPage source={createSampleIssueSource()} sourceKind="remote" t={t} />)
    })
    await flush()
    await click(tabWith("看板"))
    await click(container.querySelector('button[data-issue-id="ISS-11"]'))
    await flush()
    expect(container.querySelector('[data-matter-detail="ISS-11"]')).toBeTruthy()
    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector('button[data-issue-id="ISS-11"]')).toBeTruthy()
  })
})
