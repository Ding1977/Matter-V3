// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import type { IssueDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { DEFAULT_TIMELINE_COLUMNS } from "../src/client/timeline-model.ts"
import { ProjectIssueTabs, savedConfigOf, viewOfSaved } from "../src/client/views/ProjectIssueTabs.tsx"
import { WorkspaceView } from "../src/client/views/WorkspaceView.tsx"
import { defaultView, VIEW_STORAGE_KEY, type IssueViewConfig } from "../src/client/views.ts"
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
  document.body.querySelectorAll('[role="dialog"]').forEach(node => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

async function setValue(element: Element | null | undefined, value: string): Promise<void> {
  expect(element).toBeTruthy()
  if (!(element instanceof HTMLInputElement)) return
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

function panelButton(text: string): HTMLButtonElement | undefined {
  return Array.from(panel()?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    .find(button => button.textContent?.trim() === text)
}

function displayButton(): HTMLButtonElement | undefined {
  return container.querySelector<HTMLButtonElement>('button[aria-label="显示"]') ?? undefined
}

async function drag(element: Element | null | undefined, dx: number): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100 }))
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 100 + dx }))
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 100 + dx }))
  })
}

async function chooseMenu(trigger: Element | null | undefined, option: string): Promise<void> {
  expect(trigger).toBeTruthy()
  await click(trigger)
  await flush()
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find(button => button.textContent?.trim() === option)
  expect(item, `menu option ${option}`).toBeTruthy()
  await click(item)
  await flush()
}

/** Sample source with ISS-21 and ISS-22 given date ranges for the timeline. */
async function datedSource(): Promise<MatterIssueSource> {
  const base = createSampleIssueSource()
  const raw = await base.list()
  const issues: IssueDto[] = raw.map(issue => {
    if (issue.id === "ISS-21") return { ...issue, status: "in_progress", startDate: "2027-01-05", dueDate: "2027-01-20" }
    if (issue.id === "ISS-22") return { ...issue, startDate: "2027-01-10", dueDate: "2027-01-15" }
    return issue
  })
  return { ...base, list: async () => issues }
}

/** Dated sample source with a collapsed-ready done item and assignees. */
async function statusDatedSource(): Promise<MatterIssueSource> {
  const base = await createSampleIssueSource()
  const raw = await base.list()
  const issues: IssueDto[] = raw.map(issue => {
    if (issue.id === "ISS-21") {
      return { ...issue, status: "in_progress", issueType: "feature", startDate: "2027-01-05", dueDate: "2027-01-20", assignees: ["林敏"] }
    }
    if (issue.id === "ISS-22") return { ...issue, status: "done", startDate: "2027-01-10", dueDate: "2027-01-15" }
    if (issue.id === "ISS-18") return { ...issue, status: "in_progress", startDate: "2026-12-18", dueDate: "2026-12-20" }
    return issue
  })
  return { ...base, list: async () => issues }
}

describe("work-item timeline and display settings", () => {
  it("mounts the timeline shape in the issue workspace and persists its display options", async () => {
    const source = await datedSource()
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={onOpenIssue} titleKey="tab_issues" introKey="introIssues" />)
    })
    await flush()

    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    expect(panel()?.querySelector("[data-timeline-options]")).toBeTruthy()
    await chooseMenu(panel()?.querySelector('button[aria-label="分组"]'), "状态")
    await chooseMenu(panel()?.querySelector('button[aria-label="时间轴缩放"]'), "季")
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示今日线"]'))
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示未排期"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(panel()).toBeNull()

    expect(container.querySelector("[data-issue-timeline]")).toBeTruthy()
    expect(Number(container.querySelector("[data-timeline-view]")?.getAttribute("data-timeline-day-width"))).toBeCloseTo(0.9, 5)
    expect(Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row")))
      .toEqual(["ISS-22", "ISS-21", "ISS-18"])
    expect(container.querySelector('[data-timeline-bar="ISS-21"]')?.getAttribute("data-tone")).toBe("active")
    expect(container.querySelector('[data-timeline-bar="ISS-22"]')?.getAttribute("data-tone")).toBe("planned")
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)
    expect(container.querySelector("[data-timeline-unscheduled-section]")).toBeNull()
    expect(container.querySelectorAll("[data-timeline-reference]").length).toBeGreaterThan(0)

    const stored = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ type?: string; groupBy?: string; timeline?: Record<string, unknown> }>
    }
    expect(stored.views?.[0]).toMatchObject({
      type: "timeline",
      groupBy: "status",
      timeline: { showToday: false, showUnscheduled: false },
    })
    expect(Number(stored.views?.[0]?.timeline?.zoom)).toBeCloseTo(0.9, 5)

    await click(container.querySelector('[data-timeline-row="ISS-21"] [data-timeline-head]'))
    await flush()
    expect(onOpenIssue).toHaveBeenCalledTimes(1)
    expect(onOpenIssue.mock.calls[0]?.[0]?.id).toBe("ISS-21")

    await click(displayButton())
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示未排期"]'))
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示里程碑"]'))
    await flush()
    await click(displayButton())
    await flush()
    const unscheduledToggle = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-unscheduled]")
    expect(unscheduledToggle?.getAttribute("aria-expanded")).toBe("false")
    expect(container.querySelector("[data-timeline-unscheduled-section]")).toBeNull()
    await click(unscheduledToggle)
    expect(container.querySelector("[data-timeline-unscheduled-section]")?.textContent).toContain("未排期")
    expect(container.querySelector('[data-timeline-unscheduled="ISS-23"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-timeline-reference]")).toHaveLength(0)
  })

  it("mounts the timeline shape in the project work-item tab and honors its display options", async () => {
    const source = await datedSource()
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<ProjectIssueTabs source={source} t={t} projectId="PRJ-1" archived={false} onOpenIssue={onOpenIssue} />)
    })
    await flush()
    expect(container.querySelector("[data-project-issue-tabs]")).toBeTruthy()

    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    expect(panel()?.querySelector("[data-timeline-options]")).toBeTruthy()
    await chooseMenu(panel()?.querySelector('button[aria-label="时间轴缩放"]'), "季")
    await flush()
    await click(displayButton())
    await flush()

    expect(container.querySelector("[data-project-issues-timeline]")).toBeTruthy()
    expect(Number(container.querySelector("[data-timeline-view]")?.getAttribute("data-timeline-day-width"))).toBeCloseTo(0.9, 5)
    expect(Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row")))
      .toContain("ISS-21")
    expect(container.querySelector('[data-timeline-bar="ISS-21"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-timeline-reference]").length).toBeGreaterThan(0)

    await click(displayButton())
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示左侧列表"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector("[data-timeline-view]")?.getAttribute("data-head-hidden")).toBe("true")
    expect(container.querySelectorAll("[data-timeline-head]")).toHaveLength(0)

    const row = container.querySelector("[data-timeline-row]")
    expect(row?.getAttribute("data-timeline-row")).toBe("ISS-22")
    await click(container.querySelector('[data-timeline-bar="ISS-22"]'))
    await flush()
    expect(onOpenIssue).toHaveBeenCalled()
    expect(onOpenIssue.mock.calls[0]?.[0]?.id).toBe("ISS-22")
  })

  it("nests child work items and collapses them under their parent", async () => {
    const source = await datedSource()
    const raw = await source.list()
    const issues = raw.map(issue => {
      if (issue.id === "ISS-22") return { ...issue, status: "in_progress", parentId: "ISS-21" }
      return issue
    })
    const nested: MatterIssueSource = { ...source, list: async () => issues }
    await act(async () => {
      root.render(<WorkspaceView source={nested} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    const rowIds = () => Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row"))
    expect(rowIds()).toContain("ISS-21")
    expect(rowIds().indexOf("ISS-22")).toBe(rowIds().indexOf("ISS-21") + 1)
    const toggle = container.querySelector<HTMLButtonElement>('[data-timeline-entry-toggle="ISS-21"]')
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    await click(toggle)
    expect(rowIds()).not.toContain("ISS-22")
    await click(toggle)
    expect(rowIds()).toContain("ISS-22")
  })

  it("drags an issue bar to reschedule and rolls back on a revision conflict", async () => {
    const source = await datedSource()
    const raw = await source.list()
    const updateIssue = vi.fn(async (request: {
      readonly issueId: string
      readonly patch: { readonly startDate?: string | null; readonly dueDate?: string | null }
    }) => {
      const current = raw.find(issue => issue.id === request.issueId)
      if (current === undefined) throw new Error("missing issue")
      return {
        ...current,
        startDate: request.patch.startDate === null ? undefined : request.patch.startDate ?? current.startDate,
        dueDate: request.patch.dueDate === null ? undefined : request.patch.dueDate ?? current.dueDate,
        rev: current.rev + 1,
      }
    })
    const okSource = { ...source, updateIssue } as MatterIssueSource
    await act(async () => {
      root.render(<WorkspaceView source={okSource} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    // The first open auto-fits the 16-day range to 24px/day (clamped); +20px snaps one day.
    await drag(container.querySelector('[data-timeline-bar="ISS-21"]'), 20)
    await flush()
    expect(updateIssue).toHaveBeenCalledTimes(1)
    expect(updateIssue.mock.calls[0]?.[0]).toMatchObject({
      issueId: "ISS-21",
      baseRev: 1,
      patch: { startDate: "2027-01-08", dueDate: "2027-01-23" },
    })
    expect(container.querySelector('[data-timeline-row="ISS-21"]')?.textContent).toContain("2027-01-23")

    act(() => { root.unmount() })
    root = createRoot(container)
    const reject = vi.fn(async () => { throw new Error("issue/conflict: stale revision") })
    await act(async () => {
      root.render(<WorkspaceView source={{ ...source, updateIssue: reject } as MatterIssueSource} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    await drag(container.querySelector('[data-timeline-bar="ISS-21"]'), 20)
    await flush()
    expect(container.querySelector("[data-issue-reschedule-error]")?.textContent).toContain("stale revision")
    const rowText = container.querySelector('[data-timeline-row="ISS-21"]')?.textContent ?? ""
    expect(rowText).toContain("2027-01-20")
    expect(rowText).not.toContain("2027-01-23")
  })

  it("drags a project work-item bar and writes back through the project prefixed source", async () => {
    const source = await datedSource()
    const raw = await source.list()
    const updateIssue = vi.fn(async (request: {
      readonly issueId: string
      readonly patch: { readonly startDate?: string | null; readonly dueDate?: string | null }
    }) => {
      const current = raw.find(issue => issue.id === request.issueId)
      if (current === undefined) throw new Error("missing issue")
      return {
        ...current,
        startDate: request.patch.startDate === null ? undefined : request.patch.startDate ?? current.startDate,
        dueDate: request.patch.dueDate === null ? undefined : request.patch.dueDate ?? current.dueDate,
        rev: current.rev + 1,
      }
    })
    await act(async () => {
      root.render(<ProjectIssueTabs source={{ ...source, updateIssue } as MatterIssueSource} t={t} projectId="PRJ-1" archived={false} onOpenIssue={vi.fn()} />)
    })
    await flush()
    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    await click(displayButton())
    await flush()
    await drag(container.querySelector('[data-timeline-bar="ISS-22"]'), 20)
    await flush()
    expect(updateIssue).toHaveBeenCalledTimes(1)
    expect(updateIssue.mock.calls[0]?.[0]).toMatchObject({
      issueId: "ISS-22",
      baseRev: 1,
      patch: { startDate: "2027-01-13", dueDate: "2027-01-18" },
    })
    expect(container.querySelector('[data-timeline-row="ISS-22"]')?.textContent).toContain("2027-01-18")
  })

  it("collapses done groups, switches completed visibility and row columns, and switches to timeline copy", async () => {
    const source = await statusDatedSource()
    const onOpenIssue = vi.fn()
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={onOpenIssue} titleKey="tab_issues" introKey="introIssues" />)
    })
    await flush()
    expect(container.querySelector("h1")?.textContent).toBe("工单")

    await click(displayButton())
    await flush()
    await click(panelButton("时间轴"))
    await flush()
    expect(container.querySelector("h1")?.textContent).toBe("进度图")
    expect(container.querySelector("h1")?.parentElement?.parentElement?.textContent).toContain("按时间轴查看和调整工单排期")
    expect(container.querySelector('[role="tablist"][aria-label="进度图视图"] [role="tab"]')?.textContent).toContain("进度图")
    expect(container.querySelector('button[aria-label="搜索进度图"]')).toBeTruthy()
    expect(panel()?.querySelector("[data-timeline-columns]")).toBeTruthy()
    const completedSwitch = panel()?.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="显示已完成"]')
    expect(completedSwitch).toBeTruthy()
    await click(panel()?.querySelector('[data-timeline-columns] button[aria-label="状态"]'))
    await flush()
    const storedOn = JSON.parse(window.localStorage.getItem(VIEW_STORAGE_KEY) ?? "{}") as {
      views?: Array<{ timeline?: { columns?: Record<string, boolean> } }>
    }
    expect(storedOn.views?.[0]?.timeline?.columns?.status).toBe(true)
    await click(displayButton())
    await flush()

    const rowIds = () => Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row"))
    const doneToggle = container.querySelector<HTMLButtonElement>('[data-timeline-group-toggle="done"]')
    expect(doneToggle?.getAttribute("aria-expanded")).toBe("false")
    expect(doneToggle?.textContent).toContain("已完成")
    expect(rowIds()).not.toContain("ISS-22")
    expect(rowIds()).toContain("ISS-21")

    const header = container.querySelector("[data-timeline-head]")
    for (const label of ["名称", "编号", "状态", "开始", "截止"]) expect(header?.textContent).toContain(label)
    const rowHead = container.querySelector<HTMLButtonElement>('[data-timeline-row="ISS-21"] [data-timeline-head]')
    expect(rowHead?.textContent).toContain("ISS-21")
    expect(rowHead?.textContent).toContain("进行中")
    expect(rowHead?.textContent).toContain("2027-01-05")
    expect(rowHead?.textContent).toContain("2027-01-20")
    for (const part of ["状态: 进行中", "负责人: 林敏", "开始: 2027-01-05", "截止: 2027-01-20"]) {
      expect(rowHead?.getAttribute("title")).toContain(part)
      expect(container.querySelector<HTMLButtonElement>('[data-timeline-bar="ISS-21"]')?.getAttribute("title")).toContain(part)
    }

    // Hide completed in Display: the done group disappears; enabling it restores the collapsed group.
    await click(displayButton())
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示已完成"]'))
    await flush()
    await click(displayButton())
    await flush()
    expect(container.querySelector('[data-timeline-group="done"]')).toBeNull()
    expect(rowIds()).not.toContain("ISS-22")
    await click(displayButton())
    await flush()
    await click(panel()?.querySelector('button[role="switch"][aria-label="显示已完成"]'))
    await flush()
    await click(displayButton())
    await flush()
    const restored = container.querySelector<HTMLButtonElement>('[data-timeline-group-toggle="done"]')
    expect(restored?.getAttribute("aria-expanded")).toBe("false")
    await click(restored)
    expect(rowIds()).toContain("ISS-22")
  })

  it("round-trips timeline settings through the project saved-view config", () => {
    const view: IssueViewConfig = {
      ...defaultView("时间轴视图"),
      id: "SV-1",
      name: "时间轴视图",
      type: "timeline",
      groupBy: "status",
      timeline: { ...defaultView("时间轴视图").timeline, zoom: 8, showHead: false, showToday: true, showMilestones: false, showUnscheduled: false },
    }
    const config = savedConfigOf(view)
    expect(config).toMatchObject({
      type: "timeline",
      display: { timeline: { zoom: 8, showHead: false, showToday: true, showMilestones: false, showUnscheduled: false } },
    })
    const saved = {
      id: "SV-1",
      workspaceId: "ws",
      scopeKind: "project",
      scopeId: "PRJ-1",
      name: "时间轴视图",
      config,
      sortKey: "0000001000",
      rev: 1,
      createdBy: "USR-1",
      createdAt: 1,
      updatedAt: 1,
    }
    expect((config.display?.timeline as unknown as { readonly columns?: unknown }).columns).toEqual(view.timeline.columns)
    const back = viewOfSaved(saved, t)
    expect(back.timeline.columns).toEqual(view.timeline.columns)
    expect(back).toMatchObject({
      id: "SV-1",
      name: "时间轴视图",
      type: "timeline",
      groupBy: "status",
      timeline: { zoom: 8, showHead: false, showToday: true, showMilestones: false, showUnscheduled: false },
    })
    const legacy = viewOfSaved({ ...saved, config: { version: 1, type: "timeline" } }, t)
    expect(legacy.timeline).toEqual({ zoom: 5, showHead: true, showToday: true, showMilestones: true, showUnscheduled: true, columns: DEFAULT_TIMELINE_COLUMNS })
  })
})
