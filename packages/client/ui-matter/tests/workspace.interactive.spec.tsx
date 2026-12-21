// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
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

/** Type into a controlled input through the native value setter. */
async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Find a button whose text contains the given string. */
function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

/** The toolbar display-settings trigger. */
function displayButton(): HTMLButtonElement | undefined {
  return container.querySelector<HTMLButtonElement>('button[aria-label="显示"]') ?? undefined
}

/** Switch the active view's shape through the display panel. */
async function switchShape(label: string): Promise<void> {
  await click(displayButton())
  await click(panelButton(label))
  await click(displayButton())
}

/** Find a button inside the open toolbar panel by its exact label. */
function panelButton(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find((button) => button.textContent?.trim() === text)
}

/** The open toolbar panel, if any. */
function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

/** Choose one option from an official-Menu select inside the open panel. */
async function chooseMenu(trigger: Element | null | undefined, option: string): Promise<void> {
  expect(trigger).toBeTruthy()
  await click(trigger)
  await flush()
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find((button) => button.textContent?.trim() === option)
  expect(item, `menu option ${option}`).toBeTruthy()
  await click(item)
  await flush()
}

/** Add one tag value through a create-dialog tag menu. */
async function addTagValue(trigger: Element | null | undefined, value: string): Promise<void> {
  if (document.querySelector('[role="searchbox"], [role="menu"]') === null) {
    await click(trigger)
    await flush()
  }
  const search = document.querySelector<HTMLInputElement>('[role="searchbox"], [data-search-field] input')
  expect(search).toBeTruthy()
  await fill(search, value)
  await flush()
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find((button) => button.textContent?.trim().includes(value))
  expect(item, `tag menu option ${value}`).toBeTruthy()
  await click(item)
  await flush()
}

/** View tabs in the toolbar (excludes the workspace section tabs). */
function viewTabs(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="视图"] [role="tab"]'))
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
    const headerBar = container.querySelector<HTMLElement>("header > [data-window-drag=\"true\"]")
    expect(headerBar).toBeTruthy()
    expect(headerBar?.querySelector('[role="tablist"]')).toBeTruthy()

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

    await switchShape("看板")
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
    await flush()
    expect(container.textContent).toContain("Matter 客户端 v2")
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("2")
    expect(container.textContent).not.toContain("ISS-18")

    await click(tabWith("文档"))
    await flush()
    expect(container.textContent).toContain("产品设计")
    expect(container.textContent).not.toContain("Matter 客户端 v2")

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
      create: () => Promise.reject(new Error("unused")),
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
      create: () => Promise.reject(new Error("unused")),
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    expect(container.textContent).toContain("还没有工单")
  })

  it("shows skeleton rows while the list read is pending", async () => {
    const pending: MatterIssueSource = {
      list: () => new Promise(() => undefined),
      get: () => Promise.reject(new Error("unused")),
      create: () => Promise.reject(new Error("unused")),
    }
    await act(async () => {
      root.render(<WorkspaceView source={pending} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    expect(container.querySelector('[role="status"][aria-busy="true"]')).toBeTruthy()
    expect(container.textContent).toContain("正在加载")
  })

  it("renders priority, status, due date and type on a list row", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    const row = buttonWith("ISS-18")
    expect(row?.querySelector('[title="高"]')).toBeTruthy()
    expect(row?.querySelector('[title="进行中"]')).toBeTruthy()
    expect(row?.textContent).toContain("2026-12-18")
    expect(row?.textContent).toContain("功能")
    expect(row?.querySelector('[data-issue-time="created"]')?.textContent).toMatch(/^\d{1,2}\/\d{1,2}$/)
    expect(row?.querySelector('[data-issue-time="updated"]')?.textContent).toMatch(/^\d{1,2}\/\d{1,2}$/)
    expect(row?.querySelector('[data-issue-time="created"]')?.getAttribute("title")).toContain("创建时间")
  })

  it("collapses and reopens a status group from its header", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    const header = buttonWith("待办")
    expect(header?.getAttribute("aria-expanded")).toBe("true")
    await click(header)
    expect(container.textContent).not.toContain("P3.5 工单列表接入右栏")
    expect(container.textContent).toContain("工单看板按状态分栏")
    expect(buttonWith("待办")?.getAttribute("aria-expanded")).toBe("false")
    await click(buttonWith("待办"))
    expect(container.textContent).toContain("P3.5 工单列表接入右栏")
  })

  it("filters the list from the toolbar search and clears it", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="搜索工单"]'))
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    await type(input, "看板")
    expect(container.textContent).toContain("工单看板按状态分栏")
    expect(container.textContent).not.toContain("会话标签条接 session_link")
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("1")

    await type(input, "zzz")
    expect(container.textContent).toContain("没有符合条件的工单")
    await click(buttonWith("清除搜索与筛选"))
    expect(container.textContent).toContain("会话标签条接 session_link")
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("9")

    await click(container.querySelector('button[aria-label="清除搜索"]'))
    expect(container.querySelector('input[type="search"]')).toBeNull()
    expect(container.querySelector('button[aria-label="搜索工单"]')).toBeTruthy()
  })

  it("closes the search on Escape and restores the list", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="搜索工单"]'))
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    await type(input, "看板")
    expect(container.textContent).not.toContain("会话标签条接 session_link")
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(container.querySelector('input[type="search"]')).toBeNull()
    expect(container.textContent).toContain("会话标签条接 session_link")
  })

  it("creates, renames, persists and deletes a custom view", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="新建视图"]'))
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="视图名称"]')
    await type(nameInput, "我的看板")
    await act(async () => {
      nameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(viewTabs().map((tab) => tab.textContent)).toEqual(["全部工单", "我的看板 9"])
    expect(viewTabs()[1]?.getAttribute("aria-selected")).toBe("true")

    await click(displayButton())
    await click(panelButton("看板"))
    expect(panel()).toBeTruthy()
    await click(displayButton())
    expect(container.querySelectorAll("button[data-issue-id]").length).toBeGreaterThan(0)

    await click(viewTabs()[0])
    expect(container.querySelectorAll("button[data-issue-id]")
      .length).toBe(0)
    expect(container.querySelector('[data-matter-list="issues"]')).toBeTruthy()

    await click(viewTabs()[1])
    expect(container.querySelectorAll("button[data-issue-id]").length).toBeGreaterThan(0)

    act(() => { root.unmount() })
    root = createRoot(container)
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    expect(viewTabs().map((tab) => tab.textContent)).toEqual(["全部工单", "我的看板 9"])
    expect(container.querySelectorAll("button[data-issue-id]").length).toBeGreaterThan(0)

    await click(container.querySelector('button[aria-label="删除视图：我的看板"]'))
    expect(viewTabs().map((tab) => tab.textContent)).toEqual(["全部工单 9"])
    expect(container.querySelector('[data-matter-list="issues"]')).toBeTruthy()
  })

  it("adds and clears filter conditions from the filter panel", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="筛选"]'))
    expect(panel()).toBeTruthy()
    await click(panelButton("添加条件"))
    const field = panel()?.querySelector<HTMLButtonElement>('button[aria-label="筛选字段"]')
    expect(field?.textContent).toContain("状态")
    await chooseMenu(panel()?.querySelector('button[aria-label="筛选值"]'), "进行中")
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("2")
    expect(container.textContent).not.toContain("会话标签条接 session_link")
    expect(container.querySelector('button[aria-label="筛选（1 条）"]')).toBeTruthy()

    await click(panelButton("清空"))
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("9")
    await click(container.querySelector('button[aria-label="筛选"]'))
    expect(panel()).toBeNull()
  })

  it("clears filters from the no-match state", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="筛选"]'))
    await click(panelButton("添加条件"))
    await click(container.querySelector('button[aria-label^="筛选"]'))
    expect(container.textContent).toContain("没有符合条件的工单")
    await click(buttonWith("清除搜索与筛选"))
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("9")
  })

  it("changes and resets display settings from the display panel", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(displayButton())
    await click(panelButton("看板"))
    expect(panel()).toBeTruthy()
    expect(document.activeElement).toBe(panel())
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(displayButton())
    await click(displayButton())
    await click(panelButton("列表"))
    await click(panel()?.querySelector('button[role="switch"][aria-label="紧凑密度"]'))
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示空分组"]'))
    await click(panelButton("类型"))
    await click(panelButton("创建时间"))
    await click(panelButton("更新时间"))
    await chooseMenu(panel()?.querySelector('button[aria-label="排序"]'), "优先级")
    await chooseMenu(panel()?.querySelector('button[aria-label="分组"]'), "优先级")
    await click(displayButton())

    const list = container.querySelector('[data-matter-list="issues"]')
    expect(list?.getAttribute("data-density")).toBe("compact")
    const rowButtons = (): HTMLButtonElement[] => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-matter-list="issues"] li button'))
    expect(rowButtons()).toHaveLength(9)
    expect(rowButtons()[0]?.textContent).toContain("ISS-21")
    expect(rowButtons()[0]?.textContent).not.toContain("功能")
    expect(rowButtons()[0]?.querySelector('[data-issue-time="created"]')).toBeNull()
    expect(rowButtons()[0]?.querySelector('[data-issue-time="updated"]')).toBeNull()
    expect(container.textContent).toContain("高")
    expect(container.textContent).toContain("紧急")

    await click(displayButton())
    await click(panelButton("重置为默认"))
    await click(displayButton())
    expect(container.querySelector('[data-matter-list="issues"]')?.getAttribute("data-density")).toBe("normal")
    expect(rowButtons()[0]?.textContent).toContain("功能")
    expect(rowButtons()[0]?.querySelector('[data-issue-time="created"]')).toBeTruthy()
    expect(rowButtons()[0]?.querySelector('[data-issue-time="updated"]')).toBeTruthy()
    expect(container.querySelector('button[aria-label="显示"]')?.outerHTML).not.toContain("activeDot")
  })
})

/** The open create dialog, if any. */
function createDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')
}

/** Fill a controlled input or textarea through its native value setter. */
async function fill(element: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string): Promise<void> {
  expect(element).toBeTruthy()
  const proto = element instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Native element click (runs activation behaviour, e.g. submit and checkbox toggle). */
async function nativeClick(element: HTMLElement | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.click() })
}

describe("create work item", () => {
  it("removes the page-header actions and opens the dialog from the toolbar", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="sample" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    const headerText = container.querySelector("header")?.textContent ?? ""
    expect(headerText).not.toContain("刷新")
    expect(headerText).not.toContain("新建工单")

    await click(container.querySelector('button[aria-label="新建工单"]'))
    const dialog = createDialog()
    expect(dialog).toBeTruthy()
    const title = dialog?.querySelector<HTMLInputElement>('input[aria-label="工单标题"]')
    expect(document.activeElement).toBe(title)
    expect(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    const expand = dialog?.querySelector<HTMLButtonElement>('button[aria-label="展开"]')
    expect(expand?.getAttribute("aria-pressed")).toBe("false")
    await click(expand)
    expect(dialog?.querySelector('button[aria-label="收起"]')?.getAttribute("aria-pressed")).toBe("true")

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(createDialog()).toBeNull()
  })

  it("keeps the create dialog open when Escape closes an open search menu", async () => {
    await act(async () => {
      root.render(<WorkspaceView source={createSampleIssueSource()} sourceKind="sample" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="新建工单"]'))
    const dialog = createDialog()
    await fill(dialog?.querySelector('input[aria-label="工单标题"]'), "保留草稿")
    await click(dialog?.querySelector('button[aria-label="类型"]'))
    await flush()
    const search = document.querySelector<HTMLInputElement>('[role="searchbox"]')
    expect(search).toBeTruthy()
    await fill(search, "不存在的类型")
    await flush()
    await act(async () => {
      search?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    await flush()
    expect(createDialog()).toBeTruthy()
    expect(createDialog()?.querySelector<HTMLInputElement>('input[aria-label="工单标题"]')?.value).toBe("保留草稿")
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    expect(createDialog()).toBeNull()
  })

  it("submits the create form, reloads the list and opens the created item", async () => {
    const sample = createSampleIssueSource()
    const create = vi.fn((request: Parameters<MatterIssueSource["create"]>[0]) => sample.create(request))
    const source: MatterIssueSource = {
      list: () => sample.list(),
      get: (issueId) => sample.get(issueId),
      create,
      listProjects: () => sample.listProjects!(),
    }
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={onOpenIssue} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="新建工单"]'))
    await flush()
    const dialog = createDialog()
    await fill(dialog?.querySelector('input[aria-label="工单标题"]'), "新工单测试")
    await fill(dialog?.querySelector('textarea[aria-label="描述"]'), "描述正文")
    await chooseMenu(dialog?.querySelector('button[aria-label="类型"]'), "缺陷")
    await chooseMenu(dialog?.querySelector('button[aria-label="优先级"]'), "紧急")
    await chooseMenu(dialog?.querySelector('button[aria-label="项目"]'), "Matter 客户端 v2")
    await addTagValue(dialog?.querySelector('button[aria-label="领域"]'), "pm")
    await addTagValue(dialog?.querySelector('button[aria-label="领域"]'), "ui")
    await click(dialog?.querySelector('button[aria-label="领域"]'))
    await addTagValue(dialog?.querySelector('button[aria-label="标签"]'), "界面")
    await addTagValue(dialog?.querySelector('button[aria-label="标签"]'), "列表")
    await click(dialog?.querySelector('button[aria-label="标签"]'))
    await click(dialog?.querySelector('button[aria-label="截止"]'))
    await flush()
    const dueDay = document.querySelector<HTMLButtonElement>('[role="dialog"]:not([aria-modal="true"]) button[data-date]')
    const dueValue = dueDay?.getAttribute("data-date")
    expect(dueValue).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await click(dueDay)
    await flush()
    const submit = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(submit?.disabled).toBe(false)
    await nativeClick(submit)
    await flush()
    await flush()
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      title: "新工单测试",
      issueType: "bug",
      priority: "p0",
      projectId: "PRJ-1",
      areas: ["pm", "ui"],
      labels: ["界面", "列表"],
      dueDate: dueValue,
      md: "描述正文",
    })
    expect(onOpenIssue).toHaveBeenCalledWith(expect.objectContaining({ title: "新工单测试" }))
    expect(createDialog()).toBeNull()
    expect(container.textContent).toContain("新工单测试")
  })

  it("keeps the dialog open and reports a failed create", async () => {
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = {
      list: () => sample.list(),
      get: (issueId) => sample.get(issueId),
      create: () => Promise.reject(new Error("issue/duplicate")),
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="新建工单"]'))
    const dialog = createDialog()
    await fill(dialog?.querySelector('input[aria-label="工单标题"]'), "失败工单")
    await nativeClick(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(createDialog()).toBeTruthy()
    expect(createDialog()?.textContent).toContain("创建失败")
    expect(createDialog()?.textContent).toContain("issue/duplicate")
    expect(createDialog()?.querySelector<HTMLInputElement>('input[aria-label="工单标题"]')?.value).toBe("失败工单")
    expect(createDialog()?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
  })

  it("continuous create keeps the dialog open and does not open detail", async () => {
    const sample = createSampleIssueSource()
    const create = vi.fn((request: Parameters<MatterIssueSource["create"]>[0]) => sample.create(request))
    const source: MatterIssueSource = {
      list: () => sample.list(),
      get: (issueId) => sample.get(issueId),
      create,
    }
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={onOpenIssue} />)
    })
    await flush()
    await click(container.querySelector('button[aria-label="新建工单"]'))
    const dialog = createDialog()
    const more = dialog?.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="连续创建"]')
    expect(more?.getAttribute("aria-checked")).toBe("false")
    await nativeClick(more)
    expect(more?.getAttribute("aria-checked")).toBe("true")
    await fill(dialog?.querySelector('input[aria-label="工单标题"]'), "连续 1")
    await nativeClick(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    await flush()
    expect(create).toHaveBeenCalledTimes(1)
    expect(createDialog()).toBeTruthy()
    expect(createDialog()?.querySelector<HTMLInputElement>('input[aria-label="工单标题"]')?.value).toBe("")
    expect(onOpenIssue).not.toHaveBeenCalled()
    await fill(createDialog()?.querySelector('input[aria-label="工单标题"]'), "连续 2")
    await nativeClick(createDialog()?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    await flush()
    expect(create).toHaveBeenCalledTimes(2)
    expect(onOpenIssue).not.toHaveBeenCalled()
    expect(container.textContent).toContain("连续 2")
  })
})

describe("IssueDetailView", () => {
  it("renders the detail blocks assembled inside the page container", async () => {
    await act(async () => {
      root.render(<IssueDetailView source={createSampleIssueSource()} t={t} issueId="ISS-18" />)
    })
    await flush()

    expect(container.textContent).toContain("工单看板按状态分栏")
    const header = container.querySelector<HTMLElement>('[data-ui-template="header"]')
    expect(header?.textContent).toContain("工单看板按状态分栏")
    expect(header?.textContent).not.toContain("ISS-18")
    expect(header?.querySelector("[data-status]")).toBeNull()
    expect(container.textContent).toContain("目标")
    expect(container.querySelector('[role="tablist"][aria-label="详情视图"]')).toBeTruthy()
    expect(Array.from(container.querySelectorAll("[data-detail-block]")).map((node) => node.getAttribute("data-detail-block"))).toEqual([
      "properties", "body", "links", "review", "activity", "timeline",
    ])
    expect(container.textContent).toContain("进行中")
    expect(container.textContent).toContain("我")
    expect(container.textContent).toContain("小帮手")
    expect(container.textContent).toContain("DOC-3")
    expect(container.textContent).toContain("交付物")
    expect(container.querySelectorAll("ul li").length).toBeGreaterThan(0)
  })

  it("shows a failure with retry when the detail read rejects", async () => {
    const source: MatterIssueSource = {
      list: () => Promise.resolve([]),
      get: () => Promise.reject(new Error("issue/not-found")),
      create: () => Promise.reject(new Error("unused")),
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
      create: () => Promise.reject(new Error("unused")),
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
    await switchShape("看板")
    await click(container.querySelector('button[data-issue-id="ISS-11"]'))
    await flush()
    expect(container.querySelector('[data-matter-detail="ISS-11"]')).toBeTruthy()
    await click(buttonWith("返回列表"))
    await flush()
    expect(container.querySelector('button[data-issue-id="ISS-11"]')).toBeTruthy()
  })
})
