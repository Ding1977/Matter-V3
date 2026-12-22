// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { civilDay } from "../src/client/timeline-model.ts"
import type { TimelineZoom } from "../src/client/timeline-model.ts"
import { TimelineView, type TimelineGroup, type TimelineReferenceMarker, type TimelineUnscheduledItem } from "../src/client/views/TimelineView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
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

async function setRange(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
    input?.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function groups(): readonly TimelineGroup[] {
  return [
    {
      id: "doing",
      title: "进行中",
      count: 2,
      entries: [
        {
          id: "e1",
          title: "官网改版",
          subtitle: "PRJ-1 · 进行中",
          icon: <span data-test-dot="" />,
          badges: <span>有风险</span>,
          startDate: "2027-01-05",
          endDate: "2027-01-20",
          progress: 0.5,
          tone: "active",
          barLabel: "1/20",
          milestones: [{ id: "M1", title: "上线", date: "2027-01-15", state: "next" }],
        },
        { id: "e2", title: "无日期项目", subtitle: "PRJ-2 · 计划中" },
      ],
    },
    {
      id: "planned",
      title: "计划中",
      entries: [
        { id: "e3", title: "二月启动", startDate: "2027-02-01", tone: "planned" },
      ],
    },
  ]
}

interface HarnessProps {
  readonly onOpen?: (id: string) => void
  readonly initialZoom?: TimelineZoom
  readonly showToday?: boolean
  readonly showMilestones?: boolean
  readonly selectedId?: string
  readonly todayDay?: number
  readonly empty?: boolean
  readonly markers?: readonly TimelineReferenceMarker[]
  readonly unscheduled?: readonly TimelineUnscheduledItem[]
  readonly groupsOverride?: readonly TimelineGroup[]
  readonly onReschedule?: (id: string, next: { readonly startDate: string; readonly endDate: string }) => void
  readonly onMilestoneReschedule?: (milestoneId: string, date: string) => void
}

function Harness(props: HarnessProps): React.ReactNode {
  const [zoom, setZoom] = useState<TimelineZoom>(props.initialZoom ?? 5)
  const [showHead, setShowHead] = useState(true)
  const list = props.empty === true
    ? [{ id: "none", title: "", entries: [{ id: "u1", title: "未排期" }] }]
    : (props.groupsOverride ?? groups())
  return (
    <TimelineView
      groups={list}
      t={t}
      zoom={zoom}
      onZoomChange={setZoom}
      showHead={showHead}
      onShowHeadChange={setShowHead}
      showToday={props.showToday ?? true}
      showMilestones={props.showMilestones ?? true}
      selectedId={props.selectedId}
      onOpen={props.onOpen ?? (() => undefined)}
      todayDay={props.todayDay ?? civilDay("2027-01-10")}
      emptyText={props.empty === true ? "没有可画的日期" : undefined}
      {...(props.markers === undefined ? {} : { markers: props.markers })}
      {...(props.unscheduled === undefined ? {} : { unscheduled: props.unscheduled })}
      {...(props.onReschedule === undefined ? {} : { onReschedule: props.onReschedule })}
      {...(props.onMilestoneReschedule === undefined ? {} : { onMilestoneReschedule: props.onMilestoneReschedule })}
    />
  )
}

async function render(props: HarnessProps = {}): Promise<void> {
  await act(async () => {
    root.render(<Harness {...props} />)
  })
}

describe("TimelineView", () => {
  it("draws groups, rows, bars, progress, milestones and the today line", async () => {
    await render()
    expect(container.querySelector("[data-timeline-view]")).toBeTruthy()
    expect(container.querySelector("[data-timeline-range]")?.textContent).toContain("2027-")
    expect(container.querySelectorAll('[data-band="major"] span').length).toBeGreaterThan(0)
    expect(Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row")))
      .toEqual(["e1", "e2", "e3"])

    const bar = container.querySelector<HTMLElement>('[data-timeline-bar="e1"]')
    expect(bar).toBeTruthy()
    expect(bar?.getAttribute("data-tone")).toBe("active")
    expect(bar?.style.left).not.toBe("")
    expect(bar?.style.width).not.toBe("")
    expect(bar?.textContent).toContain("1/20")
    expect(bar?.querySelector('[aria-hidden="true"]')?.getAttribute("style")).toContain("width: 50%")
    expect(container.querySelector('[data-timeline-bar="e2"]')).toBeNull()

    const milestone = container.querySelector('[data-timeline-milestone="M1"]')
    expect(milestone).toBeTruthy()
    expect(milestone?.getAttribute("data-milestone-state")).toBe("next")
    expect(container.querySelectorAll("[data-timeline-today-line]").length).toBe(3)
    expect(container.querySelector("[data-timeline-row='e1'] [data-timeline-head]")?.textContent).toContain("官网改版")
    expect(container.querySelector("[data-timeline-row='e1'] [data-timeline-head]")?.textContent).toContain("有风险")
  })

  it("indents and collapses nested child entries", async () => {
    const nested: readonly TimelineGroup[] = [{
      id: "g",
      title: "",
      entries: [
        {
          id: "parent",
          title: "父工单",
          startDate: "2027-01-05",
          endDate: "2027-01-20",
          children: [
            {
              id: "child",
              title: "子工单",
              startDate: "2027-01-08",
              endDate: "2027-01-12",
              children: [{ id: "grand", title: "孙工单", startDate: "2027-01-09", endDate: "2027-01-10" }],
            },
          ],
        },
        { id: "other", title: "独立工单", startDate: "2027-01-11", endDate: "2027-01-12" },
      ],
    }]
    await render({ groupsOverride: nested })
    const rowIds = () => Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row"))
    expect(rowIds()).toEqual(["parent", "child", "grand", "other"])
    expect(container.querySelector('[data-timeline-bar="child"]')).toBeTruthy()
    const toggle = container.querySelector<HTMLButtonElement>('[data-timeline-entry-toggle="parent"]')
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    await click(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(rowIds()).toEqual(["parent", "other"])
    expect(container.querySelector('[data-timeline-bar="child"]')).toBeNull()
    await click(toggle)
    expect(rowIds()).toEqual(["parent", "child", "grand", "other"])
    const childRow = container.querySelector('[data-timeline-row="child"]')
    expect((childRow?.firstElementChild as HTMLElement | null)?.style.paddingLeft).toBe("24px")
  })

  it("drags bars, resizes edges and drags milestone markers with day snapping", async () => {
    const onReschedule = vi.fn()
    const onMilestoneReschedule = vi.fn()
    await render({ onReschedule, onMilestoneReschedule })
    // Default zoom is 5px/day with a 2-day snap step; +20px moves by 4 days.
    const bar = container.querySelector('[data-timeline-bar="e1"]')
    expect(bar?.getAttribute("data-draggable")).toBe("true")
    await drag(bar, 20)
    expect(onReschedule).toHaveBeenLastCalledWith("e1", { startDate: "2027-01-09", endDate: "2027-01-24" })

    await drag(container.querySelector('[data-timeline-bar="e1"] [data-resize-edge="start"]'), 10)
    expect(onReschedule).toHaveBeenLastCalledWith("e1", { startDate: "2027-01-07", endDate: "2027-01-20" })
    await drag(container.querySelector('[data-timeline-bar="e1"] [data-resize-edge="end"]'), -10)
    expect(onReschedule).toHaveBeenLastCalledWith("e1", { startDate: "2027-01-05", endDate: "2027-01-18" })

    const milestone = container.querySelector('[data-timeline-milestone="M1"]')
    expect(milestone?.getAttribute("data-draggable")).toBe("true")
    await drag(milestone, 10)
    expect(onMilestoneReschedule).toHaveBeenLastCalledWith("M1", "2027-01-17")
  })

  it("keeps bars read-only without a reschedule callback", async () => {
    await render()
    const bar = container.querySelector('[data-timeline-bar="e1"]')
    expect(bar?.getAttribute("data-draggable")).toBeNull()
    expect(bar?.querySelector("[data-resize-edge]")).toBeNull()
    expect(container.querySelector('[data-timeline-milestone="M1"]')?.getAttribute("data-draggable")).toBeNull()
  })

  it("zooms continuously, collapses groups and opens rows from the head or bar", async () => {
    const onOpen = vi.fn()
    await render({ onOpen })
    const width = () => Number(container.querySelector("[data-timeline-view]")?.getAttribute("data-timeline-day-width"))
    expect(width()).toBe(5)
    const slider = container.querySelector<HTMLInputElement>('input[type="range"][aria-label="时间轴缩放"]')
    expect(slider).toBeTruthy()
    expect(container.querySelector("[data-timeline-zoom-in]")?.tagName).toBe("BUTTON")
    expect(container.querySelector("[data-timeline-zoom-out]")?.tagName).toBe("BUTTON")

    await click(container.querySelector("[data-timeline-zoom-in]"))
    expect(width()).toBeCloseTo(6.25, 6)
    expect(Number(slider?.value)).toBeCloseTo(Math.log2(6.25), 5)
    await click(container.querySelector("[data-timeline-zoom-out]"))
    expect(width()).toBeCloseTo(5, 6)
    await setRange(slider, String(Math.log2(20)))
    expect(width()).toBeCloseTo(20, 6)

    const toggle = container.querySelector('[data-timeline-group-toggle="doing"]')
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    await click(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row"))).toEqual(["e3"])
    await click(toggle)
    expect(container.querySelectorAll("[data-timeline-row]")).toHaveLength(3)

    await click(container.querySelector("[data-timeline-row='e1'] [data-timeline-head]"))
    expect(onOpen).toHaveBeenLastCalledWith("e1")
    await click(container.querySelector('[data-timeline-bar="e1"]'))
    expect(onOpen).toHaveBeenLastCalledWith("e1")
  })

  it("fits the dated range to the visible width without a preset", async () => {
    await render()
    const scroll = container.querySelector<HTMLElement>("[data-timeline-scroll]")
    expect(scroll).toBeTruthy()
    Object.defineProperty(scroll, "clientWidth", { configurable: true, value: 800 })
    await click(container.querySelector("[data-timeline-fit-width]"))
    const width = Number(container.querySelector("[data-timeline-view]")?.getAttribute("data-timeline-day-width"))
    // Jan 5 – Feb 1 spans 28 days; 800px viewport minus the 190px list leaves 570px usable.
    expect(width).toBeCloseTo(570 / 28, 4)
  })

  it("hides and restores the row-head column while keeping the canvas", async () => {
    await render()
    expect(container.querySelectorAll("[data-timeline-head]").length).toBeGreaterThan(0)
    const toggle = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-head]")
    expect(toggle?.getAttribute("aria-pressed")).toBe("false")
    await click(toggle)
    expect(container.querySelector("[data-timeline-view]")?.getAttribute("data-head-hidden")).toBe("true")
    expect(container.querySelectorAll("[data-timeline-head]")).toHaveLength(0)
    expect(container.querySelector('[data-timeline-bar="e1"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-group-toggle="doing"]')).toBeTruthy()
    expect(toggle?.getAttribute("aria-pressed")).toBe("true")
    await click(toggle)
    expect(container.querySelectorAll("[data-timeline-head]").length).toBeGreaterThan(0)
  })

  it("honors today, milestone and selection flags", async () => {
    await render({ showToday: false, showMilestones: false, selectedId: "e1" })
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)
    expect(container.querySelector('[data-timeline-milestone="M1"]')).toBeNull()
    expect(container.querySelector('[data-timeline-row="e1"]')?.getAttribute("data-selected")).toBe("true")
    expect(container.querySelector("[data-timeline-today]")?.hasAttribute("disabled")).toBe(false)
  })

  it("exposes rows, bars and controls as labeled native buttons for keyboard use", async () => {
    await render()
    const head = container.querySelector<HTMLButtonElement>("[data-timeline-row='e1'] [data-timeline-head]")
    const bar = container.querySelector<HTMLButtonElement>('[data-timeline-bar="e1"]')
    expect(head?.tagName).toBe("BUTTON")
    expect(bar?.tagName).toBe("BUTTON")
    expect(bar?.getAttribute("aria-label")).toBe("官网改版 · PRJ-1 · 进行中")
    expect(container.querySelector('[role="group"][aria-label="时间轴缩放"]')).toBeTruthy()
    expect(container.querySelector("[data-timeline-today]")?.tagName).toBe("BUTTON")
    expect(container.querySelector('input[type="range"][aria-label="时间轴缩放"]')).toBeTruthy()
    expect(container.querySelector("[data-timeline-fit-width]")?.tagName).toBe("BUTTON")
  })

  it("draws milestone reference markers across rows and lists unscheduled items", async () => {
    const onOpen = vi.fn()
    const markers: readonly TimelineReferenceMarker[] = [
      { id: "PM-1", title: "发布", date: "2027-01-15", state: "next" },
      { id: "PM-2", title: "范围外", date: "2030-01-01", state: "open" },
    ]
    const unscheduled: readonly TimelineUnscheduledItem[] = [
      { id: "u1", title: "无日期工单", label: "PRJ-9", attrs: { "data-project-id": "PRJ-9" } },
    ]
    await render({ onOpen, markers, unscheduled })
    expect(container.querySelectorAll('[data-timeline-reference="PM-1"]')).toHaveLength(3)
    expect(container.querySelector('[data-timeline-reference="PM-1"]')?.getAttribute("data-marker-state")).toBe("next")
    expect(container.querySelectorAll('[data-timeline-reference="PM-2"]')).toHaveLength(0)
    const section = container.querySelector("[data-timeline-unscheduled-section]")
    expect(section?.textContent).toContain("未排期 · 1")
    const item = container.querySelector<HTMLButtonElement>('[data-timeline-unscheduled="u1"]')
    expect(item?.tagName).toBe("BUTTON")
    expect(item?.getAttribute("data-project-id")).toBe("PRJ-9")
    expect(item?.textContent).toContain("PRJ-9")
    const toggle = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-unscheduled]")
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    await click(toggle)
    expect(section?.getAttribute("data-collapsed")).toBe("true")
    expect(container.querySelector('[data-timeline-unscheduled="u1"]')).toBeNull()
    expect(section?.querySelector("[data-timeline-unscheduled-count]")?.textContent).toBe("1")
    await click(toggle)
    expect(container.querySelector('[data-timeline-unscheduled="u1"]')).toBeTruthy()
    await click(container.querySelector('[data-timeline-unscheduled="u1"]'))
    expect(onOpen).toHaveBeenLastCalledWith("u1")
    act(() => { root.unmount() })
    root = createRoot(container)
    await render({ markers, showMilestones: false })
    expect(container.querySelectorAll("[data-timeline-reference]")).toHaveLength(0)
  })

  it("shows an empty message and disables the today jump when no entry has a usable date", async () => {
    await render({ empty: true })
    expect(container.querySelector("[data-timeline-empty]")?.textContent).toBe("没有可画的日期")
    expect(container.querySelector("[data-timeline-scroll]")).toBeNull()
    expect(container.querySelector("[data-timeline-today]")?.hasAttribute("disabled")).toBe(true)
    expect(container.querySelector('input[type="range"][aria-label="时间轴缩放"]')).toBeTruthy()
  })
})
