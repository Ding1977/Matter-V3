// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { PROJECT_VIEW_STORAGE_KEY } from "../src/client/project-views.ts"
import { installDomShims } from "./dom-env.ts"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"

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
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

async function drag(element: Element | null | undefined, dx: number): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100 }))
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 100 + dx }))
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 100 + dx }))
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

/** Choose one option from an official-Menu select inside the open popover. */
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

async function setValue(element: Element | null | undefined, value: string): Promise<void> {
  expect(element).toBeTruthy()
  if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) return
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function buttonWith(text: string, within: ParentNode | null = container): HTMLButtonElement | undefined {
  return Array.from((within ?? container).querySelectorAll("button"))
    .find((button) => button.textContent?.includes(text) === true || button.getAttribute("aria-label") === text)
}

function projectRows(): Element[] {
  return Array.from(container.querySelectorAll('[data-matter-list="projects"] [data-project-id]'))
}

function tabNames(): string[] {
  return Array.from(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]')).map(tab => tab.textContent ?? "")
}

/** The open toolbar popover (portaled outside the page container). */
function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

/** A button inside the open toolbar popover by visible label. */
function panelButton(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog()?.querySelectorAll("button") ?? [])
    .find(button => button.textContent?.trim() === text)
}

/** Shared toolbar display trigger. */
function displayButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('button[aria-label="显示"]')
}

/** Shared toolbar filter trigger, including its active-count label. */
function filterButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"][aria-label^="筛选"]')
}

async function render(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="projects" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
}

describe("project workspace views reuse the shared list framework", () => {
  it("uses ListTemplate, the shared board and ListToolbar's display popover to switch list, board and timeline", async () => {
    await render(createSampleIssueSource())
    const list = container.querySelector('[data-ui-template="list"][data-matter-list="projects"]')
    expect(list).toBeTruthy()
    expect(container.querySelector('[role="tablist"][aria-label="项目视图"] [role="tab"]')?.textContent).toBe("全部项目 2")
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1", "PRJ-2"])
    expect(container.querySelector("[data-project-board]")).toBeNull()

    await click(displayButton())
    await flush()
    expect(dialog()?.querySelector("[data-project-display]")).toBeTruthy()
    await click(panelButton("看板"))
    await flush()
    const board = container.querySelector("[data-project-board]")
    expect(board).toBeTruthy()
    // Same BoardView/workspace classes are used by the issue board.
    expect(board?.className).toContain("board")
    const columns = Array.from(container.querySelectorAll("[data-project-group]"))
    expect(columns).toHaveLength(1)
    expect(columns[0]?.textContent).toContain("全部项目")
    expect(columns[0]?.querySelectorAll("[data-project-id]")).toHaveLength(2)
    expect(container.querySelector('[data-project-board] [data-project-id="PRJ-1"]')?.textContent).toContain("44%")

    await chooseMenu(dialog()?.querySelector('button[aria-label="分组"]'), "状态")
    await flush()
    expect(Array.from(container.querySelectorAll("[data-project-group]")).map(group => group.getAttribute("data-project-group"))).toEqual(["planned", "active"])
    expect(container.querySelector('[data-project-group="active"] [data-project-id="PRJ-1"]')).toBeTruthy()

    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    expect(dialog()).toBeNull()
    expect(container.querySelector("[data-project-timeline]")).toBeTruthy()
    const timelineRows = Array.from(container.querySelectorAll("[data-project-timeline] [data-timeline-row]"))
    expect(timelineRows.map(row => row.getAttribute("data-timeline-row"))).toEqual(["PRJ-1"])
    expect(container.querySelector('[data-project-timeline] [data-timeline-group="active"]')?.textContent).toContain("进行中")
    expect(container.querySelector('[data-timeline-toggle-unscheduled]')?.textContent).toContain("未排期")
    expect(container.querySelector('[data-timeline-unscheduled-section]')).toBeNull()
    await click(container.querySelector('[data-project-timeline] [data-timeline-toggle-unscheduled]'))
    expect(container.querySelector("[data-timeline-unscheduled-section]")?.textContent).toContain("未排期")
    expect(container.querySelector('[data-project-timeline] [data-project-id="PRJ-2"]')).toBeTruthy()
    expect(container.textContent).toContain("2027-01-15")
    await click(container.querySelector('[data-project-timeline] [data-timeline-unscheduled-close]'))

    // Selecting from board/timeline still opens the same shared full-page project detail.
    await click(container.querySelector('[data-project-timeline] [data-timeline-row="PRJ-1"] [data-timeline-head]'))
    await flush()
    expect(container.querySelector('[data-matter-project-detail="PRJ-1"]')).toBeTruthy()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeTruthy()
    expect(container.querySelector("[data-matter-right-rail]")).toBeNull()
  })

  it("filters from the shared filter popover and search field, persists the active view, and clears back to all projects", async () => {
    const source = createSampleIssueSource()
    await render(source)
    await click(container.querySelector('button[aria-label="搜索"]'))
    await flush()
    await setValue(container.querySelector('input[name="project-view-query"]'), "DOCS")
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-2"])

    // The shared search control clears and closes in one action, exactly like issues.
    await click(container.querySelector('button[aria-label="清除搜索"]'))
    await flush()
    expect(container.querySelector('input[name="project-view-query"]')).toBeNull()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1", "PRJ-2"])

    await click(filterButton())
    await flush()
    expect(dialog()?.querySelector('[data-project-filters]')).toBeTruthy()
    expect(dialog()?.textContent).toContain(t("filterNoConditions"))
    await click(buttonWith(t("filterAddCondition"), dialog()))
    await flush()
    expect(dialog()?.querySelectorAll("[data-project-filter-row]")).toHaveLength(1)
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterValue")}"]`), "进行中")
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1"])
    expect(filterButton()?.getAttribute("aria-label")).toBe("筛选（1 条）")
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterField")}"]`), t("projectHealth"))
    await flush()
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterValue")}"]`), "有风险")
    await flush()
    expect(projectRows()).toHaveLength(0)
    expect(container.querySelector("[data-project-no-matches]")?.textContent).toContain("没有符合条件的项目")
    const stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ filters?: { conditions?: Array<{ field?: string; value?: string }> } }>
    }
    expect(stored.views?.[0]?.filters?.conditions?.[0]).toMatchObject({ field: "health", value: "at-risk" })

    await click(buttonWith(t("projectView_clear"), dialog()))
    await flush()
    expect(projectRows()).toHaveLength(2)
    await click(filterButton())
    await flush()
    expect(dialog()).toBeNull()

    // Create an at-risk project update through the shared detail controller, then filter by reported health.
    await click(buttonWith("Matter 客户端 v2"))
    await flush()
    const detail = container.querySelector('[data-matter-project-detail="PRJ-1"]')!
    await click(buttonWith("写进展", detail))
    await flush()
    const form = detail.querySelector('[data-update-form="create"]')
    await setValue(form?.querySelector('select[name="update-health"]'), "at-risk")
    await click(buttonWith("发布更新", form ?? detail))
    await flush()
    await click(filterButton())
    await flush()
    await click(buttonWith(t("filterAddCondition"), dialog()))
    await flush()
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterField")}"]`), t("projectHealth"))
    await flush()
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterValue")}"]`), "有风险")
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1"])
    expect(projectRows()[0]?.textContent).toContain("有风险")
  })

  it("hides archived projects by default and reveals them through the shared display switch", async () => {
    const source = createSampleIssueSource()
    await source.archiveProject?.({ projectId: "PRJ-2", baseRev: 1 })
    await render(source)
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1"])
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("1")
    await click(displayButton())
    await flush()
    const closedSelect = dialog()?.querySelector<HTMLButtonElement>(`button[aria-label="${t("projectView_showClosed")}"]`)
    expect(closedSelect?.textContent).toContain(t("projectView_closed_hide"))
    await chooseMenu(closedSelect, t("projectView_closed_archived"))
    await click(displayButton())
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1", "PRJ-2"])
    expect(projectRows()[1]?.textContent).toContain("已归档")
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("2")
    const stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as { views?: Array<{ showArchived?: boolean }> }
    expect(stored.views?.[0]?.showArchived).toBe(true)

    // Archived state is also a filter condition field alongside status/priority/health/lead/label.
    await click(filterButton())
    await flush()
    await click(buttonWith(t("filterAddCondition"), dialog()))
    await flush()
    const fieldTrigger = dialog()?.querySelector<HTMLButtonElement>(`button[aria-label="${t("filterField")}"]`)
    await click(fieldTrigger)
    await flush()
    const fieldOptions = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).map(button => button.textContent?.trim())
    for (const fieldLabel of [t("field_status"), t("field_priority"), t("projectHealth"), t("projectLead"), t("field_labels"), t("field_archived")]) {
      expect(fieldOptions).toContain(fieldLabel)
    }
    const archivedField = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("field_archived"))
    await click(archivedField)
    await flush()
    await chooseMenu(dialog()?.querySelector(`button[aria-label="${t("filterValue")}"]`), t("projectView_archived"))
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-2"])
  })

  it("creates, renames, configures, persists and deletes a personal saved view through the shared toolbar", async () => {
    const source = createSampleIssueSource()
    await render(source)
    expect(tabNames()).toEqual(["全部项目 2"])

    // Shared clone-as-view enters inline naming immediately, like issues.
    await click(buttonWith("新建视图"))
    await flush()
    const newName = container.querySelector<HTMLInputElement>('[role="tablist"][aria-label="项目视图"] input[aria-label="视图名称"]')
    expect(newName?.value).toBe("视图 2")
    await setValue(newName, "发布看板")
    await act(async () => {
      newName?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flush()
    expect(tabNames()).toEqual(["全部项目", "发布看板 2"])
    expect(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]')[1]?.getAttribute("aria-selected")).toBe("true")
    let stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as { activeId: string; views: Array<{ id: string; name: string; type: string; groupBy: string; showArchived: boolean }> }
    expect(stored.views).toHaveLength(2)
    expect(stored.activeId).not.toBe("all-projects")

    await click(displayButton())
    await flush()
    await click(panelButton("看板"))
    await chooseMenu(dialog()?.querySelector('button[aria-label="分组"]'), "优先级")
    await chooseMenu(dialog()?.querySelector('button[aria-label="排序"]'), "优先级")
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector("[data-project-board]")).toBeTruthy()
    expect(Array.from(container.querySelectorAll("[data-project-group]")).map(group => group.getAttribute("data-project-group"))).toEqual(["p1", "p2"])

    const activeTab = container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]')[1]
    await act(async () => {
      activeTab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    await flush()
    const renameInput = container.querySelector('input[aria-label="视图名称"]')
    expect(renameInput).toBeTruthy()
    await setValue(renameInput, "发布计划")
    await act(async () => {
      renameInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await flush()
    expect(tabNames()).toEqual(["全部项目", "发布计划 2"])
    stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as typeof stored
    expect(stored.views[1]).toMatchObject({ name: "发布计划", type: "board", groupBy: "priority", sort: "priority", showArchived: false })

    // Switch back to built-in list, then return to the saved board view.
    await click(Array.from(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]'))[0])
    await flush()
    expect(container.querySelector("[data-ui-template='list'][data-matter-list='projects']")).toBeTruthy()
    await click(Array.from(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]'))[1])
    await flush()
    expect(container.querySelector("[data-project-board]")).toBeTruthy()
    expect(Array.from(container.querySelectorAll("[data-project-group]")).map(group => group.getAttribute("data-project-group"))).toEqual(["p1", "p2"])

    // A fresh mount re-reads the persisted personal view and its active tab.
    act(() => { root.unmount() })
    root = createRoot(container)
    await render(source)
    expect(tabNames()).toEqual(["全部项目", "发布计划 2"])
    expect(container.querySelector("[data-project-board]")).toBeTruthy()
    expect(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]')[1]?.getAttribute("aria-selected")).toBe("true")

    await click(buttonWith("删除视图：发布计划"))
    await flush()
    expect(tabNames()).toEqual(["全部项目 2"])
    expect(container.querySelector("[data-matter-list='projects']")).toBeTruthy()
    expect(container.querySelectorAll('[role="tablist"][aria-label="项目视图"] [role="tab"]')[0]?.getAttribute("aria-selected")).toBe("true")
    expect(buttonWith("删除视图：全部项目")).toBeUndefined()
    stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as typeof stored
    expect(stored.views).toHaveLength(1)
    expect(stored.activeId).toBe("all-projects")
  })

  it("keeps shared toolbar default view names collision-free after deletes", async () => {
    await render(createSampleIssueSource())
    const acceptDefaultName = async (): Promise<HTMLInputElement | null> => {
      const input = container.querySelector<HTMLInputElement>('[role="tablist"][aria-label="项目视图"] input[aria-label="视图名称"]')
      await act(async () => {
        input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      await flush()
      return input
    }
    await click(buttonWith("新建视图"))
    await flush()
    expect((await acceptDefaultName())?.value).toBe("视图 2")
    expect(tabNames()).toEqual(["全部项目", "视图 2 2"])
    await click(buttonWith("新建视图"))
    await flush()
    expect((await acceptDefaultName())?.value).toBe("视图 3")
    expect(tabNames()).toEqual(["全部项目", "视图 2", "视图 3 2"])
    await click(buttonWith("删除视图：视图 2"))
    await flush()
    expect(tabNames()).toEqual(["全部项目", "视图 3 2"])
    await click(buttonWith("新建视图"))
    await flush()
    expect((await acceptDefaultName())?.value).toBe("视图 4")
    expect(tabNames()).toEqual(["全部项目", "视图 3", "视图 4 2"])
  })

  it("hides New project when the source only offers read methods", async () => {
    const readOnly: MatterIssueSource = { ...createSampleIssueSource() }
    delete readOnly.createProject
    await render(readOnly)
    expect(container.querySelector('[data-matter-action="create-project"]')).toBeNull()
    expect(buttonWith("新建项目")).toBeUndefined()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1", "PRJ-2"])
  })

  it("renders project icon, color, independent milestone and summary columns, shows stale updates, and honors display property switches", async () => {
    const base = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...base,
      listProjects: async (options) => (await base.listProjects?.(options) ?? [])
        .map(project => project.id === "PRJ-1" ? { ...project, healthStale: true } : project),
    }
    await render(source)
    const row = () => container.querySelector('[data-matter-list="projects"] [data-project-id="PRJ-1"]')
    const columns = () => container.querySelector('[data-ui-template="columns"]')
    expect(row()?.querySelector('[data-project-color="blue"]')).toBeTruthy()
    expect(row()?.querySelector('[data-project-icon="🚀"]')?.textContent).toBe("🚀")
    expect(columns()?.querySelector('[data-column="key"]')?.textContent).toContain("项目 Key")
    const keyCell = row()?.querySelector('[data-column="key"] [data-project-key]')
    expect(keyCell?.textContent).toBe("MATTER")
    expect(keyCell?.parentElement?.getAttribute("data-column")).toBe("key")
    expect(row()?.querySelector('[data-project-summary]')).toBeNull()
    expect(columns()?.querySelector('[data-column="milestones"]')?.textContent).toContain("里程碑")
    expect(columns()?.querySelector('[data-column="summary"]')).toBeNull()
    const milestone = row()?.querySelector('[data-column="milestones"] [data-project-milestone="MIL-1"]')
    expect(milestone?.textContent).toContain("Beta 发布")
    expect(milestone?.getAttribute("title")).toContain("Beta 发布")
    expect(milestone?.querySelector('[data-milestone-state]')).toBeTruthy()
    expect(row()?.querySelector('[data-project-health-stale]')?.textContent).toContain(t("projectHealthStale"))

    await click(displayButton())
    await flush()
    const summaryChip = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="摘要"]')
    expect(summaryChip?.getAttribute("aria-pressed")).toBe("false")
    await click(summaryChip)
    await flush()
    expect(summaryChip?.getAttribute("aria-pressed")).toBe("true")
    expect(row()?.querySelector('[data-column="summary"] [data-project-summary]')?.textContent).toContain("打通工单、项目与文档的桌面协作主链路")
    expect(row()?.querySelector('[data-project-summary]')?.getAttribute("title")).toContain("打通工单、项目与文档的桌面协作主链路")
    let stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ properties?: Record<string, boolean> }>
    }
    expect(stored.views?.[0]?.properties?.summary).toBe(true)

    const keyChip = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="项目 Key"]')
    expect(keyChip?.getAttribute("aria-pressed")).toBe("true")
    await click(keyChip)
    await flush()
    expect(keyChip?.getAttribute("aria-pressed")).toBe("false")
    expect(columns()?.querySelector('[data-column="key"]')).toBeNull()
    expect(row()?.querySelector('[data-project-key]')).toBeNull()
    await click(keyChip)
    await flush()
    expect(columns()?.querySelector('[data-column="key"]')).toBeTruthy()

    const milestoneChip = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="里程碑"]')
    expect(milestoneChip?.getAttribute("aria-pressed")).toBe("true")
    await click(milestoneChip)
    await flush()
    expect(milestoneChip?.getAttribute("aria-pressed")).toBe("false")
    expect(columns()?.querySelector('[data-column="milestones"]')).toBeNull()
    expect(row()?.querySelector('[data-project-milestone]')).toBeNull()
    await click(milestoneChip)
    await flush()
    expect(columns()?.querySelector('[data-column="milestones"]')).toBeTruthy()

    if (dialog() === null) {
      await click(displayButton())
      await flush()
    }
    const progressChip = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="进度"]')
    expect(progressChip?.getAttribute("aria-pressed")).toBe("true")
    await click(progressChip)
    await flush()
    expect(progressChip?.getAttribute("aria-pressed")).toBe("false")
    expect(row()?.querySelector('[data-project-progress]')).toBeNull()

    // Board cards reuse the same property switches: summary stays visible while progress is hidden and stale health remains visible.
    if (dialog() === null) {
      await click(displayButton())
      await flush()
    }
    await click(panelButton("看板"))
    await flush()
    const card = () => container.querySelector('[data-project-board] [data-project-id="PRJ-1"]')
    expect(card()).toBeTruthy()
    expect(card()?.querySelector('[data-project-summary]')?.textContent).toContain("打通工单、项目与文档的桌面协作主链路")
    expect(card()?.querySelector('[data-project-progress]')).toBeNull()
    expect(card()?.querySelector('[data-project-health-stale]')?.textContent).toContain(t("projectHealthStale"))

    // Reset restores the default display: summary returns to its opt-in column and metrics return to their defaults.
    if (dialog() === null) {
      await click(displayButton())
      await flush()
    }
    await click(panelButton(t("displayReset")))
    await flush()
    expect(container.querySelector("[data-project-board]")).toBeNull()
    expect(row()?.querySelector('[data-project-summary]')).toBeNull()
    expect(row()?.querySelector('[data-project-milestone="MIL-1"]')).toBeTruthy()
    expect(row()?.querySelector('[data-column="key"] [data-project-key]')).toBeTruthy()
    stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as typeof stored
    expect(stored.views?.[0]?.properties?.summary).toBe(false)
    expect(stored.views?.[0]?.properties?.key).toBe(true)
    expect(stored.views?.[0]?.properties?.milestones).toBe(true)
    expect(stored.views?.[0]?.properties?.progress).toBe(true)
  })

  it("drags a project bar and milestone to reschedule, with rollback on conflict", async () => {
    const base = createSampleIssueSource()
    const updateProject = vi.fn(async (request: Parameters<NonNullable<MatterIssueSource["updateProject"]>>[0]) => {
      if (base.updateProject === undefined) throw new Error("missing project write port")
      return base.updateProject(request)
    })
    const updateMilestone = vi.fn(async (request: Parameters<NonNullable<MatterIssueSource["updateMilestone"]>>[0]) => {
      if (base.updateMilestone === undefined) throw new Error("missing milestone write port")
      return base.updateMilestone(request)
    })
    await render({ ...base, updateProject, updateMilestone })
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    // PRJ-1 runs 2026-12-01 → 2027-01-15; the first open fits 46 days to ~12.39px/day with a 1-day snap, so +20px is +2 days.
    await drag(container.querySelector('[data-project-timeline] [data-timeline-bar="PRJ-1"]'), 20)
    await flush()
    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(updateProject.mock.calls[0]?.[0]).toMatchObject({
      projectId: "PRJ-1",
      baseRev: 1,
      patch: { startDate: "2026-12-04", targetDate: "2027-01-18" },
    })
    expect(container.querySelector("[data-project-timeline]")?.textContent).toContain("2027-01-18")

    await drag(container.querySelector('[data-project-timeline] [data-timeline-milestone="MIL-1"]'), 20)
    await flush()
    expect(updateMilestone).toHaveBeenCalledTimes(1)
    expect(updateMilestone.mock.calls[0]?.[0]).toMatchObject({
      milestoneId: "MIL-1",
      patch: { targetDate: "2027-01-18" },
    })
    expect(container.querySelector('[data-timeline-milestone="MIL-1"]')?.getAttribute("aria-label")).toContain("2027-01-18")

    act(() => { root.unmount() })
    root = createRoot(container)
    const fresh = createSampleIssueSource()
    const conflict = vi.fn(async () => { throw new Error("project/conflict: stale revision") })
    await render({ ...fresh, updateProject: conflict })
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    await drag(container.querySelector('[data-project-timeline] [data-timeline-bar="PRJ-1"]'), 20)
    await flush()
    expect(container.textContent).toContain("stale revision")
    const rowText = container.querySelector('[data-timeline-row="PRJ-1"]')?.textContent ?? ""
    expect(rowText).toContain("2026-12-01")
    expect(rowText).toContain("2027-01-15")
    expect(rowText).not.toContain("2026-12-04")
    expect(rowText).not.toContain("2027-01-18")
  })

  it("persists timeline options, enables grouping and keeps the row-head control in sync", async () => {
    await render(createSampleIssueSource())
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    expect(dialog()?.querySelector("[data-timeline-options]")).toBeTruthy()
    await chooseMenu(dialog()?.querySelector('button[aria-label="分组"]'), "状态")
    await chooseMenu(dialog()?.querySelector('button[aria-label="时间轴缩放"]'), "季")
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="显示今日线"]'))
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="显示里程碑"]'))
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="显示未排期"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(dialog()).toBeNull()
    expect(Number(container.querySelector("[data-timeline-view]")?.getAttribute("data-timeline-day-width"))).toBeCloseTo(0.9, 5)
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)
    expect(container.textContent).not.toContain("未排期")
    expect(container.querySelector('[data-project-timeline] [data-timeline-group="active"]')?.textContent).toContain("进行中")

    await click(displayButton())
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="显示左侧列表"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector("[data-timeline-view]")?.getAttribute("data-head-hidden")).toBe("true")
    expect(container.querySelectorAll("[data-timeline-head]")).toHaveLength(0)
    const stored = JSON.parse(window.localStorage.getItem(PROJECT_VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ timeline?: Record<string, unknown> }>
    }
    expect(stored.views?.[0]?.timeline).toMatchObject({
      showHead: false, showToday: false, showMilestones: false, showUnscheduled: false,
    })
    expect(Number(stored.views?.[0]?.timeline?.zoom)).toBeCloseTo(0.9, 5)
    await click(displayButton())
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="显示左侧列表"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelectorAll("[data-timeline-head]").length).toBeGreaterThan(0)
  })

  it("keeps the timeline in the shared loading/empty/error state slots", async () => {
    const base = createSampleIssueSource()
    await render({ ...base, listProjects: async () => [] })
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector("[data-project-timeline]")).toBeTruthy()
    expect(container.querySelector("[data-matter-empty='projects']")).toBeTruthy()

    act(() => { root.unmount() })
    root = createRoot(container)
    await render({ ...base, listProjects: async () => { throw new Error("网络断开") } })
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector("[data-project-timeline] [role='alert']")?.textContent).toContain("网络断开")
    expect(buttonWith(t("retry"), container.querySelector("[data-project-timeline]"))).toBeTruthy()
  })

  it("sorts descending and toggles compact list density from the shared display popover", async () => {
    await render(createSampleIssueSource())
    await click(displayButton())
    await flush()
    await chooseMenu(dialog()?.querySelector('button[aria-label="排序"]'), "优先级")
    await flush()
    await click(displayButton())
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-1", "PRJ-2"])
    await click(displayButton())
    await flush()
    expect(dialog()?.querySelector('button[aria-label="升序"]')).toBeTruthy()
    await click(dialog()?.querySelector('button[aria-label="升序"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(projectRows().map(row => row.getAttribute("data-project-id"))).toEqual(["PRJ-2", "PRJ-1"])
    expect(container.querySelector('[data-ui-template="list"][data-density="normal"]')).toBeTruthy()
    await click(displayButton())
    await flush()
    await click(dialog()?.querySelector('button[role="switch"][aria-label="紧凑密度"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector('[data-ui-template="list"][data-matter-list="projects"]')?.getAttribute("data-density")).toBe("compact")
  })
})
