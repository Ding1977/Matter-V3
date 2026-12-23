// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTranslator } from "../src/client/locale.ts"
import { civilDay, DEFAULT_TIMELINE_COLUMNS, estimateTimelineLabelWidth, isoDay, timelineTickUnits, TIMELINE_BAR_MIN_WIDTH, TIMELINE_TICK_LABEL_PADDING } from "../src/client/timeline-model.ts"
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
  document.body.querySelectorAll('[role="menu"]').forEach(node => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

async function chooseZoomLevel(label: string): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>('[data-timeline-view] button[aria-label="时间轴缩放"]')
  await click(trigger)
  await flush()
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    .find(button => button.textContent?.trim() === label)
  expect(item, `zoom option ${label}`).toBeTruthy()
  await click(item)
  await flush()
}

async function panWithPointer(target: Element | null | undefined, dx: number): Promise<void> {
  expect(target).toBeTruthy()
  await act(async () => {
    target?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 300 }))
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 300 + dx }))
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 300 + dx }))
  })
}

async function wheel(target: Element | null | undefined, init: WheelEventInit): Promise<void> {
  expect(target).toBeTruthy()
  await act(async () => {
    target?.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }))
  })
}

async function key(target: Element | null | undefined, keyName: string): Promise<void> {
  expect(target).toBeTruthy()
  await act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true }))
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
  readonly columns?: import("../src/client/timeline-model.ts").TimelineColumnSettings
  readonly onReschedule?: (id: string, next: { readonly startDate: string; readonly endDate: string }) => void
  readonly onMilestoneReschedule?: (milestoneId: string, date: string) => void
}

function Harness(props: HarnessProps): ReactNode {
  const [zoom, setZoom] = useState<TimelineZoom>(props.initialZoom ?? 5)
  const [showHead, setShowHead] = useState(true)
  const list = props.empty === true
    ? [{ id: "none", title: "", entries: [{ id: "u1", title: "未排期" }] }]
    : (props.groupsOverride ?? groups())
  return (
    <>
      <button type="button" data-test-toggle-head="" onClick={() => { setShowHead(value => !value) }}>toggle head</button>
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
        {...(props.columns === undefined ? {} : { columns: props.columns })}
      {...(props.onReschedule === undefined ? {} : { onReschedule: props.onReschedule })}
        {...(props.onMilestoneReschedule === undefined ? {} : { onMilestoneReschedule: props.onMilestoneReschedule })}
      />
    </>
  )
}

async function render(props: HarnessProps = {}): Promise<void> {
  await act(async () => {
    root.render(<Harness {...props} />)
  })
  await flush()
}

function attr(name: string): string | null {
  return container.querySelector("[data-timeline-view]")?.getAttribute(name) ?? null
}

function dayWidth(): number {
  return Number(attr("data-timeline-day-width"))
}

function viewStart(): number {
  return Number(attr("data-timeline-view-start"))
}

function canvasWidth(): number {
  return Number(attr("data-timeline-canvas-width"))
}

describe("TimelineView", () => {
  it("draws groups, rows, bars, progress, milestones and one today guide with a header pill", async () => {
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
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(3)
    expect(container.querySelector("[data-timeline-today-pill]")?.textContent).toMatch(/1月10日|Jan 10/)
    expect(container.querySelector("[data-timeline-row='e1'] [data-timeline-head]")?.textContent).toContain("官网改版")
    expect(container.querySelector("[data-timeline-row='e1'] [data-timeline-head]")?.textContent).toContain("有风险")
  })

  it("auto-fits dated entries on first open so data does not start in a blank block", async () => {
    await render()
    // Jan 5 – Feb 1 spans 28 days; the default 800px viewport minus the 190px list leaves 610px,
    // and fit keeps 20px margins on each side (570px usable).
    expect(dayWidth()).toBeCloseTo(570 / 28, 5)
    const bar = container.querySelector<HTMLElement>('[data-timeline-bar="e1"]')
    expect(Number.parseFloat(bar?.style.left ?? "")).toBeGreaterThanOrEqual(0)
    expect(Number.parseFloat(bar?.style.left ?? "") + Number.parseFloat(bar?.style.width ?? "")).toBeLessThanOrEqual(canvasWidth() + 2)
    expect(container.querySelector("[data-timeline-range]")?.textContent).toContain("2027-01")
  })

  it("aligns header ticks, grid lines, today guides and bars from one projection", async () => {
    await render({ initialZoom: 4 })
    const start = viewStart()
    const zoom = dayWidth()
    const width = canvasWidth()
    const headerLefts = Array.from(container.querySelectorAll<HTMLElement>('[data-band="major"] [data-timeline-tick]'))
      .map(tick => Number.parseFloat(tick.style.left))
      .filter(left => left > 0.5 && left < width - 0.5)
      .sort((left, right) => left - right)
    expect(headerLefts.length).toBeGreaterThan(0)
    for (const row of Array.from(container.querySelectorAll("[data-timeline-row]"))) {
      const track = row.querySelector("[data-timeline-track]")
      const gridLefts = Array.from(track?.querySelectorAll<HTMLElement>("[data-timeline-grid]") ?? [])
        .map(line => Number.parseFloat(line.style.left))
        .filter(left => left > 0.5 && left < width - 0.5)
        .sort((left, right) => left - right)
      expect(gridLefts).toHaveLength(headerLefts.length)
      for (let index = 0; index < headerLefts.length; index += 1) {
        expect(gridLefts[index]).toBeCloseTo(headerLefts[index] ?? 0, 4)
      }
    }
    const bar = container.querySelector<HTMLElement>('[data-timeline-bar="e1"]')
    const expectedLeft = (civilDay("2027-01-05")! - start) * zoom
    const expectedWidth = 16 * zoom
    expect(Number.parseFloat(bar?.style.left ?? "")).toBeCloseTo(expectedLeft, 3)
    expect(Number.parseFloat(bar?.style.width ?? "")).toBeCloseTo(expectedWidth, 3)
    const todayLeft = (civilDay("2027-01-10")! - start + 0.5) * zoom
    const todayLine = container.querySelector<HTMLElement>("[data-timeline-today-line]")
    const todayPill = container.querySelector<HTMLElement>("[data-timeline-today-pill]")
    expect(Number.parseFloat(todayLine?.style.left ?? "")).toBeCloseTo(todayLeft, 3)
    expect(Number.parseFloat(todayPill?.style.left ?? "")).toBeCloseTo(todayLeft, 3)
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

  it("drags bars, resizes edges and drags milestone markers with day snapping and no fixed-range bounds", async () => {
    const onReschedule = vi.fn()
    const onMilestoneReschedule = vi.fn()
    await render({ onReschedule, onMilestoneReschedule, initialZoom: 4 })
    // Explicit 4px/day zoom with a 2-day snap: +20px moves 3 snap steps = 6 days.
    const bar = container.querySelector('[data-timeline-bar="e1"]')
    expect(bar?.getAttribute("data-draggable")).toBe("true")
    await drag(bar, 20)
    expect(onReschedule).toHaveBeenLastCalledWith("e1", { startDate: "2027-01-11", endDate: "2027-01-26" })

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

  it("zooms continuously from a density control, collapses groups and opens rows from the head or bar", async () => {
    const onOpen = vi.fn()
    await render({ onOpen, initialZoom: 4 })
    expect(dayWidth()).toBe(4)
    expect(container.querySelector("[data-timeline-zoom-in]")?.tagName).toBe("BUTTON")
    expect(container.querySelector("[data-timeline-zoom-out]")?.tagName).toBe("BUTTON")
    expect(container.querySelector("[data-timeline-zoom-slider]")).toBeNull()
    expect(container.querySelector("[data-timeline-zoom-level]")?.textContent).toBe("月")

    await click(container.querySelector("[data-timeline-zoom-in]"))
    expect(dayWidth()).toBeCloseTo(5, 6)
    expect(container.querySelector("[data-timeline-zoom-level]")?.textContent).toBe("周")
    await click(container.querySelector("[data-timeline-zoom-out]"))
    expect(dayWidth()).toBeCloseTo(4, 6)
    await chooseZoomLevel("季")
    expect(dayWidth()).toBeCloseTo(0.9, 5)
    expect(container.querySelector("[data-timeline-zoom-level]")?.textContent).toBe("季")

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

  it("anchors zoom at the viewport center and at the mouse pointer without jumping", async () => {
    await render({ initialZoom: 4 })
    const width = canvasWidth()
    const start = viewStart()
    const centerDayBefore = start + width / (2 * 4)
    await click(container.querySelector("[data-timeline-zoom-in]"))
    expect(dayWidth()).toBeCloseTo(5, 6)
    expect(viewStart() + width / (2 * 5)).toBeCloseTo(centerDayBefore, 5)

    const scrolledStart = viewStart()
    const scrolledZoom = dayWidth()
    // Pointer at clientX 300: 0 rect.left, 190px head column fallback → 110px into the pane.
    const pointerX = 300 - 190
    const pointerDay = scrolledStart + pointerX / scrolledZoom
    await wheel(container.querySelector("[data-timeline-scroll]"), { ctrlKey: true, deltaY: -100, clientX: 300 })
    const zoomed = dayWidth()
    expect(zoomed).toBeGreaterThan(scrolledZoom)
    expect(viewStart() + pointerX / zoomed).toBeCloseTo(pointerDay, 4)
  })

  it("pans infinitely by pointer drag, horizontal wheel, Shift+wheel and arrow keys", async () => {
    await render({ initialZoom: 4 })
    const initial = viewStart()
    const zoom = dayWidth()
    const track = container.querySelector('[data-timeline-track="e1"]')
    await panWithPointer(track, -100)
    const afterDrag = viewStart()
    expect(afterDrag).toBeCloseTo(initial + 100 / zoom, 5)
    expect(container.querySelector("[data-timeline-view]")?.getAttribute("data-panning")).toBeNull()

    const scroll = container.querySelector("[data-timeline-scroll]")
    await wheel(scroll, { deltaX: 40 })
    expect(viewStart()).toBeCloseTo(afterDrag + 40 / zoom, 5)
    const afterWheel = viewStart()
    await wheel(scroll, { deltaY: 30, shiftKey: true })
    expect(viewStart()).toBeCloseTo(afterWheel + 30 / zoom, 5)
    const afterShift = viewStart()
    await key(scroll, "ArrowRight")
    expect(viewStart()).toBeCloseTo(afterShift + canvasWidth() / 8 / zoom, 5)
    await key(scroll, "ArrowLeft")
    expect(viewStart()).toBeCloseTo(afterShift, 4)

    // Drag on a bar/head must not pan the canvas.
    const headOnlyStart = viewStart()
    await panWithPointer(container.querySelector('[data-timeline-bar="e1"]'), -120)
    expect(viewStart()).toBeCloseTo(headOnlyStart, 6)
    await panWithPointer(container.querySelector('[data-timeline-row="e1"] [data-timeline-head]'), -120)
    expect(viewStart()).toBeCloseTo(headOnlyStart, 6)
  })

  it("pans decades away without fixed edges or an unbounded tick DOM", async () => {
    await render({ initialZoom: 4 })
    const scroll = container.querySelector("[data-timeline-scroll]")
    const zoom = dayWidth()
    // Move the view start roughly 12 years into the future.
    await wheel(scroll, { deltaX: 365.25 * 12 * zoom })
    const farStart = viewStart()
    expect(farStart).toBeGreaterThan(civilDay("2038-01-01")!)
    expect(container.querySelector("[data-timeline-range]")?.textContent).toContain("203")
    expect(container.querySelectorAll("[data-timeline-tick]").length).toBeLessThan(120)
    expect(container.querySelectorAll('[data-band="major"] span').length).toBeLessThan(80)
    expect(container.querySelector('[data-timeline-today-edge="left"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)

    // Move far into the past as well; ticks and grid continue, bars report off-screen arrows.
    await wheel(scroll, { deltaX: -365.25 * 50 * zoom })
    expect(viewStart()).toBeLessThan(civilDay("1995-01-01")!)
    expect(container.querySelectorAll("[data-timeline-tick]").length).toBeLessThan(120)
    expect(container.querySelector('[data-timeline-today-edge="right"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-offscreen="right"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-bar="e1"]')).toBeNull()
  })

  it("centers today on the Today button, shows a date pill and edge shortcuts when today leaves the view", async () => {
    await render({ initialZoom: 4 })
    await wheel(container.querySelector("[data-timeline-scroll]"), { deltaX: 4200 })
    expect(container.querySelector('[data-timeline-today-edge="left"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)

    await click(container.querySelector("[data-timeline-today]"))
    const width = canvasWidth()
    expect(container.querySelector("[data-timeline-today-edge]")).toBeNull()
    expect(viewStart()).toBeCloseTo(civilDay("2027-01-10")! + 0.5 - width / (2 * 4), 5)
    const todayLine = container.querySelector<HTMLElement>("[data-timeline-today-line]")
    expect(Number.parseFloat(todayLine?.style.left ?? "")).toBeCloseTo(width / 2, 0)
    const pill = container.querySelector<HTMLElement>("[data-timeline-today-pill]")
    expect(pill).toBeTruthy()
    expect(Number.parseFloat(pill?.style.left ?? "")).toBeCloseTo(width / 2, 0)

    await wheel(container.querySelector("[data-timeline-scroll]"), { deltaX: 4200 })
    const edge = container.querySelector<HTMLButtonElement>('[data-timeline-today-edge="left"]')
    expect(edge).toBeTruthy()
    await click(edge)
    expect(container.querySelector("[data-timeline-today-edge]")).toBeNull()
    expect(viewStart()).toBeCloseTo(civilDay("2027-01-10")! + 0.5 - width / (2 * 4), 5)
  })

  it("fits the dated range to the visible width and still pans afterwards", async () => {
    await render({ initialZoom: 30 })
    expect(dayWidth()).toBe(24)
    const scroll = container.querySelector<HTMLElement>("[data-timeline-scroll]")
    expect(scroll).toBeTruthy()
    Object.defineProperty(scroll, "clientWidth", { configurable: true, value: 800 })
    await wheel(scroll, { deltaX: 800 })
    await click(container.querySelector("[data-timeline-fit-width]"))
    // Jan 5 – Feb 1 spans 28 days; 800px viewport minus the 190px list leaves 610px,
    // fit subtracts 40px of horizontal margin → 570px usable.
    expect(dayWidth()).toBeCloseTo(570 / 28, 4)
    expect(container.querySelector("[data-timeline-range]")?.textContent).toContain("2027-01")
    const e1 = container.querySelector<HTMLElement>('[data-timeline-bar="e1"]')
    expect(Number.parseFloat(e1?.style.left ?? "")).toBeGreaterThanOrEqual(0)
    expect(container.querySelector('[data-timeline-bar="e3"]')).toBeTruthy()
    const fittedStart = viewStart()
    await wheel(scroll, { deltaX: 40 })
    expect(viewStart()).toBeGreaterThan(fittedStart)
    expect(container.querySelector("[data-timeline-bar]")).toBeTruthy()
  })

  it("hides and restores the row-head column while keeping the canvas", async () => {
    await render()
    expect(container.querySelectorAll("[data-timeline-head]").length).toBeGreaterThan(0)
    const toggle = container.querySelector<HTMLButtonElement>("[data-test-toggle-head]")
    await click(toggle)
    expect(container.querySelector("[data-timeline-view]")?.getAttribute("data-head-hidden")).toBe("true")
    expect(container.querySelectorAll("[data-timeline-head]")).toHaveLength(0)
    expect(container.querySelector('[data-timeline-bar="e1"]')).toBeTruthy()
    expect(container.querySelector('[data-timeline-group-toggle="doing"]')).toBeTruthy()
    await click(toggle)
    expect(container.querySelectorAll("[data-timeline-head]").length).toBeGreaterThan(0)
  })

  it("honors today, milestone and selection flags", async () => {
    await render({ showToday: false, showMilestones: false, selectedId: "e1" })
    expect(container.querySelectorAll("[data-timeline-today-line]")).toHaveLength(0)
    expect(container.querySelector("[data-timeline-today-pill]")).toBeNull()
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
    expect(container.querySelector('[data-timeline-view] button[aria-label="时间轴缩放"]')).toBeTruthy()
    expect(container.querySelector("[data-timeline-fit-width]")?.tagName).toBe("BUTTON")
    const scroll = container.querySelector("[data-timeline-scroll]")
    expect(scroll?.getAttribute("tabindex")).toBe("0")
    expect(scroll?.getAttribute("aria-label")).toContain("拖动")
  })

  it("draws clearly labeled milestone reference markers and lists unscheduled items", async () => {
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
    expect(container.querySelector('[data-timeline-reference-tag="PM-1"]')?.textContent).toContain("发布")
    expect(container.querySelector('[data-timeline-reference-tag="PM-2"]')).toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-unscheduled]")
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(container.querySelector("[data-timeline-unscheduled-section]")).toBeNull()
    expect(container.querySelector("[data-timeline-unscheduled-count]")?.textContent).toBe("1")
    expect(container.querySelector('[data-timeline-unscheduled="u1"]')).toBeNull()
    await click(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    const section = container.querySelector("[data-timeline-unscheduled-section]")
    expect(section?.textContent).toContain("未排期 · 1")
    const item = container.querySelector<HTMLButtonElement>('[data-timeline-unscheduled="u1"]')
    expect(item?.tagName).toBe("BUTTON")
    expect(item?.getAttribute("data-project-id")).toBe("PRJ-9")
    expect(item?.textContent).toContain("PRJ-9")
    await click(item)
    expect(item?.getAttribute("data-active")).toBe("true")
    expect(onOpen).toHaveBeenLastCalledWith("u1")
    await click(container.querySelector("[data-timeline-unscheduled-close]"))
    expect(container.querySelector("[data-timeline-unscheduled-section]")).toBeNull()
    act(() => { root.unmount() })
    root = createRoot(container)
    await render({ markers, showMilestones: false })
    expect(container.querySelectorAll("[data-timeline-reference]")).toHaveLength(0)
    expect(container.querySelectorAll("[data-timeline-reference-tag]")).toHaveLength(0)
  })

  it("renders same-day entries as readable centered pills and off-screen entries as edge arrows", async () => {
    const singleDay: readonly TimelineGroup[] = [{
      id: "g",
      title: "",
      entries: [{ id: "one", title: "当日里程碑", startDate: "2027-01-10", endDate: "2027-01-10", tone: "active" }],
    }]
    await render({ groupsOverride: singleDay, initialZoom: 4 })
    const pill = container.querySelector<HTMLElement>('[data-timeline-bar="one"]')
    expect(pill?.getAttribute("data-same-day")).toBe("true")
    expect(Number.parseFloat(pill?.style.width ?? "")).toBe(TIMELINE_BAR_MIN_WIDTH)
    expect(Number.parseFloat(pill?.style.left ?? "") + Number.parseFloat(pill?.style.width ?? "") / 2)
      .toBeCloseTo(canvasWidth() / 2, 0)
    expect(pill?.textContent).toBe("")

    act(() => { root.unmount() })
    root = createRoot(container)
    const far = civilDay("2027-01-10")! + 500
    const spread: readonly TimelineGroup[] = [{
      id: "g",
      title: "",
      entries: [
        { id: "near", title: "近处", startDate: "2027-01-10", endDate: "2027-01-12" },
        { id: "far", title: "远处", startDate: isoDay(far), endDate: isoDay(far + 2) },
      ],
    }]
    await render({ groupsOverride: spread, initialZoom: 4 })
    const arrows = container.querySelectorAll("[data-timeline-offscreen]")
    expect(arrows.length).toBeGreaterThan(0)
    expect(container.querySelector('[data-timeline-offscreen="right"]')).toBeTruthy()
    await click(container.querySelector("[data-timeline-offscreen]"))
    const arrowAfter = container.querySelectorAll("[data-timeline-offscreen]")
    expect(arrowAfter.length).toBeLessThan(arrows.length)
  })

  it("collapses default-collapsed groups and expands or collapses all groups from the toolbar", async () => {
    const collapsedGroups: readonly TimelineGroup[] = [
      { id: "doing", title: "进行中", count: 1, entries: [{ id: "a", title: "进行中任务", startDate: "2027-01-05", endDate: "2027-01-06" }] },
      {
        id: "done", title: "已完成", count: 2, defaultCollapsed: true, entries: [
          { id: "d1", title: "已完成一", startDate: "2027-01-05", endDate: "2027-01-06" },
          { id: "d2", title: "已完成二", startDate: "2027-01-07", endDate: "2027-01-08" },
        ],
      },
    ]
    await render({ groupsOverride: collapsedGroups, initialZoom: 4 })
    const rowIds = () => Array.from(container.querySelectorAll("[data-timeline-row]")).map(row => row.getAttribute("data-timeline-row"))
    const doneToggle = container.querySelector<HTMLButtonElement>('[data-timeline-group-toggle="done"]')
    expect(doneToggle?.getAttribute("aria-expanded")).toBe("false")
    expect(doneToggle?.textContent).toContain("已完成")
    expect(doneToggle?.textContent).toContain("2")
    expect(rowIds()).toEqual(["a"])
    const allToggle = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-all-groups]")
    expect(allToggle?.textContent).toBe("展开全部分组")
    await click(allToggle)
    expect(rowIds()).toEqual(["a", "d1", "d2"])
    expect(allToggle?.textContent).toBe("折叠全部分组")
    await click(allToggle)
    expect(rowIds()).toEqual([])
    expect(allToggle?.textContent).toBe("展开全部分组")
    await click(allToggle)
    expect(rowIds()).toEqual(["a", "d1", "d2"])
    await click(doneToggle)
    expect(rowIds()).toEqual(["a"])
  })

  it("renders configurable structured columns and complete bar and title tooltips", async () => {
    const structured: readonly TimelineGroup[] = [{
      id: "doing",
      title: "进行中",
      entries: [{
        id: "ISS-42",
        title: "很长的标题用于验证单行省略与完整 tooltip",
        code: "ISS-42",
        typeLabel: "任务",
        statusValue: "in_progress",
        statusLabel: "进行中",
        priorityValue: "p1",
        priorityLabel: "高",
        assignees: ["丁绍鹏"],
        startDate: "2027-01-05",
        endDate: "2027-01-20",
        startLabel: "2027-01-05",
        endLabel: "2027-01-20",
        progress: 0.44,
        progressLabel: "44%",
        healthValue: "at-risk",
        healthLabel: "有风险",
        labels: ["前端", "甘特"],
        milestoneLabel: "第一期",
        createdLabel: "12/1",
        updatedLabel: "12/2",
        tone: "active",
      }],
    }]
    const columns = { ...DEFAULT_TIMELINE_COLUMNS, status: true, assignee: true, progress: true, health: true, labels: true, milestone: true }
    await render({ groupsOverride: structured, columns, initialZoom: 4 })
    const header = container.querySelector("[data-timeline-head]")
    for (const label of ["名称", "编号", "类型", "状态", "优先级", "负责人", "开始", "截止", "进度", "健康", "标签", "里程碑"]) {
      expect(header?.textContent).toContain(label)
    }
    const head = container.querySelector<HTMLButtonElement>('[data-timeline-row="ISS-42"] [data-timeline-head]')
    expect(head?.tagName).toBe("BUTTON")
    expect(head?.textContent).toContain("ISS-42")
    expect(head?.textContent).toContain("任务")
    expect(head?.textContent).toContain("进行中")
    expect(head?.textContent).toContain("高")
    expect(head?.querySelector('[class*="colAssignee"]')?.getAttribute("title")).toContain("丁绍鹏")
    expect(head?.textContent).toContain("2027-01-05")
    expect(head?.textContent).toContain("2027-01-20")
    expect(head?.textContent).toContain("44%")
    expect(head?.textContent).toContain("有风险")
    expect(head?.textContent).toContain("前端")
    expect(head?.textContent).toContain("第一期")
    const title = head?.querySelector("[class*='entryTitle']")
    expect(title?.getAttribute("title")).toBe("很长的标题用于验证单行省略与完整 tooltip")
    for (const part of ["很长的标题", "状态: 进行中", "负责人: 丁绍鹏", "开始: 2027-01-05", "截止: 2027-01-20", "进度: 44%"]) {
      expect(head?.getAttribute("title")).toContain(part)
    }
    const bar = container.querySelector<HTMLButtonElement>('[data-timeline-bar="ISS-42"]')
    for (const part of ["很长的标题", "状态: 进行中", "负责人: 丁绍鹏", "开始: 2027-01-05", "截止: 2027-01-20", "进度: 44%"]) {
      expect(bar?.getAttribute("title")).toContain(part)
    }
    // Re-render with a narrower column set: hidden columns disappear from head and rows.
    act(() => { root.unmount() })
    root = createRoot(container)
    await render({ groupsOverride: structured, columns: { ...columns, id: false, type: false, status: false, priority: false, assignee: false, progress: false, health: false, labels: false, milestone: false }, initialZoom: 4 })
    expect(container.querySelector("[data-timeline-head]")?.textContent).toContain("开始")
    expect(container.querySelector("[data-timeline-head]")?.textContent).not.toContain("编号")
    expect(container.querySelector('[data-timeline-row="ISS-42"] [data-timeline-head]')?.textContent).not.toContain("ISS-42")
    expect(container.querySelector('[data-timeline-row="ISS-42"] [data-timeline-head]')?.textContent).toContain("2027-01-05")
  })

  it("keeps duplicate unscheduled names readable with distinct keys in the drawer", async () => {
    const onOpen = vi.fn()
    const duplicates: readonly TimelineUnscheduledItem[] = [
      { id: "u1", title: "从会话提炼客户需求并沉淀到项目文档", label: "ISS-54" },
      { id: "u2", title: "从会话提炼客户需求并沉淀到项目文档", label: "ISS-55" },
    ]
    await render({ onOpen, unscheduled: duplicates, initialZoom: 4 })
    const trigger = container.querySelector<HTMLButtonElement>("[data-timeline-toggle-unscheduled]")
    expect(trigger?.getAttribute("aria-expanded")).toBe("false")
    expect(trigger?.textContent).toContain("未排期")
    expect(trigger?.textContent).toContain("2")
    await click(trigger)
    const items = Array.from(container.querySelectorAll<HTMLButtonElement>("[data-timeline-unscheduled]"))
    expect(items).toHaveLength(2)
    expect(items[0]?.textContent).toContain("从会话提炼客户需求并沉淀到项目文档")
    expect(items[0]?.textContent).toContain("ISS-54")
    expect(items[1]?.textContent).toContain("ISS-55")
    expect(items[0]?.getAttribute("title")).toBe("从会话提炼客户需求并沉淀到项目文档")
    await click(items[0])
    expect(onOpen).toHaveBeenLastCalledWith("u1")
    expect(items[0]?.getAttribute("data-active")).toBe("true")
  })

  it("does not truncate or overlap rendered tick labels", async () => {
    await render({ initialZoom: 4 })
    const ticks = Array.from(container.querySelectorAll<HTMLElement>("[data-timeline-tick]"))
    expect(ticks.length).toBeGreaterThan(0)
    const width = canvasWidth()
    const unit = timelineTickUnits(4)
    for (const tick of ticks) {
      const label = tick.textContent ?? ""
      if (label === "") continue
      expect(tick.title).toBe(label)
      const left = Number.parseFloat(tick.style.left)
      const expectedUnit = tick.getAttribute("data-timeline-tick") === "major" ? unit.major : unit.minor
      expect(estimateTimelineLabelWidth(label) + TIMELINE_TICK_LABEL_PADDING)
        .toBeLessThanOrEqual(Number.parseFloat(tick.style.width) + 0.5)
      expect(left).toBeGreaterThanOrEqual(0)
      expect(left + estimateTimelineLabelWidth(label) + TIMELINE_TICK_LABEL_PADDING).toBeLessThanOrEqual(width + 0.5)
      expect(["day", "week", "month", "quarter", "half_year", "year"]).toContain(expectedUnit)
    }
  })

  it("shows an empty message on a today-centered canvas when no entry has a usable date", async () => {
    await render({ empty: true })
    expect(container.querySelector("[data-timeline-empty]")?.textContent).toBe("没有可画的日期")
    expect(container.querySelector("[data-timeline-scroll]")).toBeTruthy()
    expect(container.querySelectorAll("[data-timeline-today-line]").length).toBeGreaterThan(0)
    expect(Number.parseFloat(container.querySelector<HTMLElement>("[data-timeline-today-line]")?.style.left ?? ""))
      .toBeCloseTo(canvasWidth() / 2, 0)
    expect(container.querySelector("[data-timeline-today]")?.hasAttribute("disabled")).toBe(false)
    expect(container.querySelector('[data-timeline-view] button[aria-label="时间轴缩放"]')).toBeTruthy()
    expect(container.querySelector("[data-timeline-bar]")).toBeNull()
    await click(container.querySelector("[data-timeline-fit-width]"))
    expect(Number.parseFloat(container.querySelector<HTMLElement>("[data-timeline-today-line]")?.style.left ?? ""))
      .toBeCloseTo(canvasWidth() / 2, 0)
  })
})
